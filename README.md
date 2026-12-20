# Stream IO

## Overview

**Stream is a referral intake agent for care coordinators.** It ingests PDF
packets, extracts patient, insurance, and clinical data, applies business rules,
and pauses for human approval. Coordinators can ask follow-up questions about
the source document and generate FHIR R5 resources for EHR writeback.

The Deep Agents harness and its filesystem tools support a custom
LangGraph intake workflow. Stream uses UF’s Navigator API for chat, LlamaIndex’s LlamaParse to convert referral PDFs into LLM-ready markdown and the OpenAI Decisions API for document classification. The current workflow
supports orthopedic knee referrals.

## Why Stream exists

A **referral** is a request from one healthcare provider for another provider or
organization to evaluate or treat a patient. **Referral intake** is how the
receiving team turns that request into an accepted case ready for scheduling.

When hundreds of packets arrive from different sources, coordinators can lose
track of cases while chasing missing records. Stream brings each uploaded PDF,
its status, findings, and review decision into one view.

| Coordinator question | How Stream helps |
| --- | --- |
| Did we receive the referral? | Shows the uploaded packet and its intake status in the referral queue. |
| Is it complete? | Flags missing patient or insurance fields so staff know what to request from the referring office. |
| Is this the right service? | Checks specialty and subspecialty routing and flags mismatches for review. |
| Can we accept the patient? | Surfaces clinical findings and documentation gaps for a coordinator to review before approving or rejecting the case. |
| Does insurance require anything else? | Checks required insurance fields. Staff still verify eligibility and prior authorization with the payer. |

For interoperability, Stream exports FHIR R5 `Patient`, `ServiceRequest`, and
`DocumentReference` resources. Writing them to an EHR requires a separate integration.

## Stream architecture

```mermaid
flowchart TD
    S(["__start__"]) --> M["model<br/>UF Navigator"]
    M -.-> I["referral_intake"]
    M -.-> F["Filesystem tools<br/>ls · glob · grep · read_file<br/>write_file · edit_file · execute"]
    I --> M
    F --> M
    M -.-> E(["__end__"])

    classDef terminal fill:#e5e5e5,stroke:#222,color:#111
    classDef model fill:#eefaf8,stroke:#2dd4bf,color:#0f766e
    classDef tool fill:#faf6ed,stroke:#a67c24,color:#805b12
    class S,E terminal
    class M model
    class I,F tool
```

## LangGraph workflow

Intake combines large language model calls to interpret varied documents with
deterministic rules for routing and validation. LangGraph keeps those steps in
order and saves progress so a coordinator can pause, review, and resume.

1. **Classify the PDF.** LlamaParse converts it to Markdown. Intake continues
   only if the referral probability exceeds 0.65.
2. **Extract and route.** Navigator extracts structured fields. A routing
   mismatch pauses intake for a coordinator’s note, then ends the workflow.
3. **Validate required fields.** Check patient details first, then insurance.
   The first failed check stops intake and lists missing fields.
4. **Review clinical findings.** Extract knee-specific findings from the packet.
   The coordinator can edit them, ask questions, and approve or reject the case.

See the [full graph and review paths](docs/referral-intake-agent-flow.md).

## Setup

Start Docker and use Python 3.11+ and Node.js 20.9+ with npm. Run from the repository root.

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -e '.[dev]'
npm --prefix frontend ci
cp -n .env.example .env
```

Fill in `LLAMA_CLOUD_API_KEY`, `OPENAI_API_KEY`, `NAVIGATOR_API_KEY`,
`NAVIGATOR_MODEL`, and `LANGSMITH_API_KEY` in `.env`.

## Run the app

Start the backend on port 8123. Repeat this command after backend changes.

```bash
.venv/bin/langgraph up --wait --docker-compose compose.local.yml
```

For an existing build, restart with `./scripts/start-langgraph.sh`.
In another terminal, start the frontend from the repository root.

```bash
npm --prefix frontend run dev
```

## Use the app

1. Open [Stream](http://localhost:3000), attach a [sample PDF](knee_test_suite/),
   and send “Start a referral intake.” Use **New chat** for each additional PDF.
2. At clinical review, try “What imaging results are documented?” Check the
   findings, then provide your name and decision in the form or chat.
3. After clinical review, ask “Generate FHIR R5 resources.” Select a file to
   preview or download it.
