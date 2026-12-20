"""Generate and check Stream's minimal FHIR R5 referral resources."""

import argparse
import json
import os
import re
import sys
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from referral_intake.dates import parse_birth_date
from referral_intake.workspace import UUID_PATTERN, json_bytes

RESOURCE_TYPES = {
    "patient.json": "Patient",
    "service-request.json": "ServiceRequest",
    "document-reference.json": "DocumentReference",
}


def read_object(path: Path) -> dict:
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError(f"{path.name} must contain a JSON object.")
    json.dumps(value, allow_nan=False)
    return value


def generate(referral: dict, thread_id: str, frontend_url: str) -> dict[str, dict]:
    if not referral.get("pdf_path"):
        raise ValueError("The referral snapshot is missing its source PDF.")

    extracted = referral.get("extracted") or {}
    demographics = referral.get("patient") or extracted.get("patient") or {}
    patient = {"resourceType": "Patient", "id": thread_id}
    name = {}
    if demographics.get("first_name"):
        name["given"] = [demographics["first_name"]]
    if demographics.get("last_name"):
        name["family"] = demographics["last_name"]
    if name:
        patient["name"] = [name]
    if demographics.get("date_of_birth"):
        patient["birthDate"] = parse_birth_date(
            demographics["date_of_birth"]
        ).isoformat()

    subject = {"reference": f"Patient/{thread_id}"}
    service = {
        "resourceType": "ServiceRequest",
        "id": thread_id,
        "status": "unknown",
        "intent": "order",
        "subject": subject,
    }
    if extracted.get("service"):
        service["code"] = {"concept": {"text": extracted["service"]}}

    attachment = {
        "contentType": "application/pdf",
        "url": f"{frontend_url.rstrip('/')}/api/referrals/{thread_id}/pdf",
    }
    if referral.get("pdf_name"):
        attachment["title"] = referral["pdf_name"]
    document = {
        "resourceType": "DocumentReference",
        "id": thread_id,
        "status": "current",
        "subject": subject,
        "content": [{"attachment": attachment}],
    }
    return dict(zip(RESOURCE_TYPES, (patient, service, document), strict=True))


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def single_entry(value, field: str):
    if not isinstance(value, list) or len(value) != 1:
        raise ValueError(f"{field} must be an array with one entry")
    return value[0]


def validate(directory: Path, thread_id: str) -> None:
    patient_ref = {"reference": f"Patient/{thread_id}"}
    for name, resource_type in RESOURCE_TYPES.items():
        resource = read_object(directory / name)
        try:
            require(resource.get("resourceType") == resource_type, "wrong resourceType")
            require(resource.get("id") == thread_id, "wrong or missing resource id")
            if resource_type != "Patient":
                require(
                    resource.get("subject") == patient_ref, "invalid Patient reference"
                )
            if resource_type == "Patient":
                if "birthDate" in resource:
                    birth_date = resource["birthDate"]
                    require(
                        bool(re.fullmatch(r"\d{4}-\d{2}-\d{2}", birth_date)),
                        "invalid birthDate",
                    )
                    date.fromisoformat(birth_date)
                if "name" in resource:
                    name_entry = single_entry(resource["name"], "name")
                    require(
                        isinstance(name_entry, dict) and bool(name_entry),
                        "invalid name",
                    )
                    if "given" in name_entry:
                        given = single_entry(name_entry["given"], "name.given")
                        require(
                            isinstance(given, str) and bool(given.strip()),
                            "invalid given name",
                        )
                    if "family" in name_entry:
                        family = name_entry["family"]
                        require(
                            isinstance(family, str) and bool(family.strip()),
                            "invalid family name",
                        )
            elif resource_type == "ServiceRequest":
                require(resource.get("status") == "unknown", "invalid status")
                require(resource.get("intent") == "order", "invalid intent")
                if "code" in resource:
                    service = resource["code"]["concept"]["text"]
                    require(
                        isinstance(service, str) and bool(service.strip()),
                        "invalid service",
                    )
            else:
                require(resource.get("status") == "current", "invalid status")
                entry = single_entry(resource["content"], "content")
                attachment = entry["attachment"]
                require(
                    attachment["contentType"] == "application/pdf",
                    "expected a PDF attachment",
                )
                url = urlsplit(attachment["url"])
                require(
                    url.scheme in {"http", "https"}
                    and bool(url.hostname)
                    and url.path.endswith(f"/api/referrals/{thread_id}/pdf")
                    and not (url.query or url.fragment),
                    "invalid source PDF URL",
                )
                if "title" in attachment:
                    require(isinstance(attachment["title"], str), "invalid PDF title")
        except (ValueError, KeyError, TypeError, AttributeError) as error:
            raise ValueError(f"{name}: {error}") from error


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["generate", "validate"])
    args = parser.parse_args()
    workspace = Path.cwd()
    thread_id = workspace.name
    resources = workspace / "resources"
    try:
        require(
            bool(UUID_PATTERN.fullmatch(thread_id)), "Run from the thread workspace."
        )
        require(not resources.is_symlink(), "Invalid resources directory.")
        if args.command == "generate":
            snapshot = workspace / f"{thread_id}.json"
            if not snapshot.is_file():
                raise ValueError("Referral snapshot is unavailable until final review.")
            outputs = generate(
                read_object(snapshot),
                thread_id,
                os.getenv("STREAM_FRONTEND_URL", "http://localhost:3000"),
            )
            with TemporaryDirectory(dir=workspace) as temp:
                staged = Path(temp)
                for name, payload in outputs.items():
                    (staged / name).write_bytes(json_bytes(payload))
                validate(staged, thread_id)
                resources.mkdir(exist_ok=True)
                for name in outputs:
                    (staged / name).replace(resources / name)
        else:
            validate(resources, thread_id)
    except (OSError, ValueError, TypeError, AttributeError) as error:
        print(f"FHIR resource check failed: {error}", file=sys.stderr)
        return 1

    print("Basic JSON checks passed.")
    for name in RESOURCE_TYPES:
        print(f"/resources/{name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
