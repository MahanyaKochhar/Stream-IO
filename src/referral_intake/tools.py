"""Intake execution and read-only presentation tools for Stream."""

import json
from pathlib import Path

from langchain.tools import ToolRuntime, tool
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import ToolMessage

from referral_intake.dependencies import GraphDependencies
from referral_intake.graph import build_graph
from referral_intake.presentation import (
    CardRow,
    Component,
    PresentationInput,
    progress,
    saved_referral,
)
from referral_intake.public import public_referral
from referral_intake.workspace import (
    SOURCE_PDF,
    thread_directory,
    write_snapshot,
)


def build_referral_intake(
    dependencies: GraphDependencies,
    workspace_root: Path | None = None,
    *,
    review_model: BaseChatModel | None = None,
):
    """Bind the deterministic intake graph to its services."""
    intake = build_graph(
        dependencies, workspace_root=workspace_root, review_model=review_model
    )

    @tool(response_format="content_and_artifact")
    def referral_intake(runtime: ToolRuntime) -> tuple[str, dict]:
        """Process an attached PDF once, pausing for required human review."""
        for message in reversed(runtime.state["messages"]):
            if (
                isinstance(message, ToolMessage)
                and message.name == "referral_intake"
                and isinstance(message.artifact, dict)
                and message.artifact.get("outcome") not in (None, "processing")
                and message.artifact.get("pdf_path")
            ):
                if workspace_root is not None and message.artifact["outcome"] in (
                    "referral_approved",
                    "referral_rejected",
                ):
                    write_snapshot(
                        workspace_root,
                        runtime.config["configurable"]["thread_id"],
                        public_referral(message.artifact),
                    )
                return (
                    "Intake already completed. Use the existing referral context "
                    "or the saved source document text for additional details.",
                    message.artifact,
                )
        referral = saved_referral(runtime.state["messages"])
        if not referral.get("pdf_path"):
            return "Ask the user to attach a referral PDF before starting intake.", {}

        if workspace_root is not None:
            thread_id = runtime.config["configurable"]["thread_id"]
            source = thread_directory(workspace_root, thread_id) / SOURCE_PDF
            if (
                referral["pdf_path"] != str(source)
                or source.resolve() != source
                or not source.is_file()
            ):
                return "The source PDF is unavailable. Upload it in a new referral.", {}

        previous = {}
        last_progress = None
        first = True
        for values in intake.stream(
            {key: referral[key] for key in ("pdf_path", "pdf_name") if key in referral},
            config=runtime.config,
            stream_mode="values",
        ):
            result = public_referral(values)
            patch = {
                key: value
                for key, value in result.items()
                if key not in previous or previous[key] != value
            }
            if first or patch:
                runtime.stream_writer(
                    {
                        "type": "referral_delta",
                        "patch": patch,
                        "reset": first,
                    }
                )
            current_progress = progress(result)
            if current_progress != last_progress:
                runtime.stream_writer(current_progress)
                last_progress = current_progress
            previous = result
            if values.get("review_chat"):
                previous["review_chat"] = values["review_chat"]
            first = False

        # Structured data remains available to follow-up questions and the UI;
        # markdown and presentation state never enter the tool result.
        return json.dumps(previous, separators=(",", ":")), previous

    return referral_intake


@tool(
    args_schema=PresentationInput,
    response_format="content_and_artifact",
)
def present_referral(component: Component, rows: list[CardRow]) -> tuple[str, dict]:
    """Display selected facts from the saved referral as labeled rows in a card."""
    return "Card displayed.", {
        "type": "referral_presentation",
        "component": component,
        "rows": [row.model_dump() for row in rows],
    }
