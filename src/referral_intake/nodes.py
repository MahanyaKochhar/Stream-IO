"""Node functions for the referral intake graph."""

import json
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from langchain_core.runnables import RunnableConfig
from langgraph.errors import GraphInterrupt
from langgraph.graph import END
from langgraph.types import Command, interrupt
from pydantic import ValidationError

from referral_intake.classification import DocumentClassification
from referral_intake.clinical_requirements.models import (
    ClinicalRequirementsResult,
    ReferralDecision,
    ReferralReviewResponse,
    ReviewChatIntent,
)
from referral_intake.dependencies import GraphDependencies
from referral_intake.models import Insurance, Patient
from referral_intake.public import public_referral
from referral_intake.state import ReferralState
from referral_intake.workspace import SOURCE_MARKDOWN, thread_directory, write_snapshot


def start_intake(state: ReferralState) -> dict:
    """Record that intake has begun."""
    return {"outcome": "processing"}


def parse_pdf(
    state: ReferralState,
    config: RunnableConfig,
    dependencies: GraphDependencies,
    *,
    workspace_root: Path | None = None,
) -> dict:
    """Parse the referral PDF into Markdown using LlamaParse."""

    markdown = dependencies.parser.parse(Path(state["pdf_path"]))
    if not markdown.strip():
        raise ValueError("The referral PDF produced empty Markdown.")
    if workspace_root is not None:
        root = thread_directory(workspace_root, config["configurable"]["thread_id"])
        (root / SOURCE_MARKDOWN).write_text(markdown)
    return {"markdown": markdown}


def classify_document(
    state: ReferralState,
    dependencies: GraphDependencies,
) -> Command[Literal["extract_fields", END]]:
    """Route referrals to extraction and end unrelated document intake."""

    classification = DocumentClassification.model_validate(
        dependencies.classifier.classify(state["markdown"])
    )
    if not classification.is_referral:
        message = "Not a referral document. Please upload a patient referral packet."
        return Command(
            update={
                "document_classification": classification,
                "outcome": "not_referral_document",
                "message": message,
            },
            goto=END,
        )
    return Command(
        update={
            "document_classification": classification,
        },
        goto="extract_fields",
    )


def extract_fields(
    state: ReferralState,
    dependencies: GraphDependencies,
) -> dict:
    """Extract the small nested referral schema from parsed Markdown."""

    extracted = dependencies.extractor.extract(state["markdown"])
    return {"extracted": extracted}


def check_routing(
    state: ReferralState,
    dependencies: GraphDependencies,
) -> Command[Literal["validate_patient", "human_review"]]:
    """Apply the initial in-code specialty and subspecialty check."""

    extracted = state["extracted"]
    policy = dependencies.routing_policy
    values = {
        "specialty": extracted.specialty,
        "subspecialty": extracted.subspecialty,
    }
    allowed = {
        "specialty": policy.specialties,
        "subspecialty": policy.subspecialties,
    }

    failures = [
        name
        for name, value in values.items()
        if value is None or value.casefold() not in allowed[name]
    ]
    if failures:
        message = "Referral does not match the receiving practice's " + (
            f"routing rules: {', '.join(failures)}."
        )
        return Command(
            update={
                "outcome": "human_review_required",
                "message": message,
            },
            goto="human_review",
        )
    return Command(goto="validate_patient")


def human_review(state: ReferralState) -> dict:
    """Pause a routing mismatch until a human records a review note."""
    review_text = interrupt(
        {
            "type": "routing_review",
            "referral": public_referral(state),
        }
    )
    if not isinstance(review_text, str) or not review_text.strip():
        raise ValueError("Human review text must be a non-empty string.")
    return {"outcome": "human_reviewed", "review_text": review_text.strip()}


def validate_patient(
    state: ReferralState,
) -> Command[Literal["validate_insurance", "missing_information"]]:
    """Promote valid extracted patient data into top-level graph state."""

    extracted = state["extracted"].patient
    try:
        patient = Patient.model_validate(extracted.model_dump())
    except ValidationError as error:
        missing = _missing_fields("patient", error)
        return Command(
            update={
                "missing_fields": missing,
                "outcome": "needs_information",
                "message": (
                    "Missing required patient information: "
                    f"{_missing_field_labels(missing)}."
                ),
            },
            goto="missing_information",
        )

    return Command(
        update={
            "patient": patient,
            "missing_fields": [],
        },
        goto="validate_insurance",
    )


def validate_insurance(
    state: ReferralState,
) -> Command[Literal["missing_information", "clinical_requirements"]]:
    """Promote valid extracted insurance data into top-level graph state."""

    extracted = state["extracted"].insurance
    try:
        insurance = Insurance.model_validate(extracted.model_dump())
    except ValidationError as error:
        missing = _missing_fields("insurance", error)
        return Command(
            update={
                "missing_fields": missing,
                "outcome": "needs_information",
                "message": (
                    "Missing required insurance information: "
                    f"{_missing_field_labels(missing)}."
                ),
            },
            goto="missing_information",
        )

    return Command(
        update={
            "insurance": insurance,
            "missing_fields": [],
        },
        goto="clinical_requirements",
    )


def review_referral_packet(
    state: ReferralState,
    config: RunnableConfig,
    *,
    workspace_root: Path | None = None,
    answer_question: Callable | None = None,
) -> dict:
    """Pause for a human to approve or reject the referral packet."""
    referral = public_referral(state)
    clinical = ClinicalRequirementsResult.model_validate(state["clinical_requirements"])
    expected_ids = {requirement.id for requirement in clinical.requirements}
    chat = []
    error = None
    while True:
        request = {"type": "clinical_review", "referral": referral}
        if chat:
            request["review_chat"] = chat.copy()
        if error:
            request["error"] = error
        try:
            response = interrupt(request)
        except GraphInterrupt:
            if workspace_root is not None:
                write_snapshot(
                    workspace_root, config["configurable"]["thread_id"], referral
                )
            raise
        error = None
        if isinstance(response, dict) and response.get("type") == "chat":
            text = str(response.get("text", "")).strip()
            chat.append({"role": "human", "text": text})
            coordinator = str(response.get("reviewed_by") or "").strip()
            answer = (
                answer_question(
                    json.dumps(referral), state["markdown"], chat.copy(), coordinator
                ).result()
                if answer_question is not None
                else "Please use the referral review form to record your decision."
            )
            # Older checkpoints may contain a plain-text answer to a question.
            intent = (
                ReviewChatIntent(decision=None, reviewed_by=None, reply=answer)
                if isinstance(answer, str)
                else ReviewChatIntent.model_validate(answer)
            )
            name = (intent.reviewed_by or "").strip()
            if name and not any(
                name.casefold() in turn["text"].casefold()
                for turn in chat
                if turn["role"] == "human"
            ):
                name = ""
            name = name or coordinator
            if intent.decision is None or not name:
                reply = intent.reply.strip() or (
                    "What name should I record for the coordinator?"
                    if intent.decision
                    else "Could you clarify what you would like to do?"
                )
                chat.append({"role": "assistant", "text": reply})
                continue
            response = {
                "decision": intent.decision,
                "reviewed_by": name,
                "findings": response.get(
                    "findings", referral["clinical_requirements"]["findings"]
                ),
            }

        try:
            review = ReferralReviewResponse.model_validate(response)
            finding_ids = [finding.requirement_id for finding in review.findings]
            if (
                len(finding_ids) != len(expected_ids)
                or set(finding_ids) != expected_ids
            ):
                raise ValueError(
                    "Reviewed findings must match the clinical requirements."
                )
        except (ValidationError, ValueError):
            error = (
                "The review could not be recorded. Check the reviewer name "
                "and findings, then try again."
            )
            continue
        break

    decision = review.decision
    outcome = (
        "referral_approved"
        if decision is ReferralDecision.APPROVE
        else "referral_rejected"
    )
    result = {
        "clinical_requirements": ClinicalRequirementsResult(
            skill=clinical.skill,
            references=clinical.references,
            requirements=clinical.requirements,
            findings=review.findings,
            decision=decision,
            reviewed_by=review.reviewed_by,
            reviewed_at=datetime.now(UTC).isoformat(),
        ),
        "outcome": outcome,
    }
    if chat:
        result["review_chat"] = chat
    if workspace_root is not None:
        write_snapshot(
            workspace_root,
            config["configurable"]["thread_id"],
            public_referral({**state, **result}),
        )
    return result


def missing_information(state: ReferralState) -> dict:
    """Finalize a missing-information outcome."""
    return {
        "outcome": "needs_information",
        "message": state.get("message", "Required referral information is missing."),
    }


def _missing_fields(prefix: str, error: ValidationError) -> list[str]:
    """Return stable field paths for programmatic validation handling."""

    return sorted({f"{prefix}.{item['loc'][0]}" for item in error.errors()})


def _missing_field_labels(fields: list[str]) -> str:
    """Format validation paths for referral coordinators."""

    return ", ".join(
        field.rsplit(".", 1)[-1]
        .replace("_", " ")
        .replace(" id", " ID")
        .replace("member ID", "Member ID")
        for field in fields
    )
