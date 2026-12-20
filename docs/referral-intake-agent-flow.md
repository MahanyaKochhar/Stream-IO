# Referral intake flow

[Setup and operation](../README.md) · [Standalone diagram](referral-intake-agent-flow.mmd)

```mermaid
flowchart TD
    START([Start]) --> INIT[start_intake]
    INIT --> PARSE[parse_pdf<br/>LlamaParse to Markdown]
    PARSE --> CLASSIFY{classify_document<br/>Decisions API: referral probability}
    CLASSIFY -->|probability <= 0.65| NOT_REFERRAL([Not a referral document])
    CLASSIFY -->|probability > 0.65| EXTRACT[extract_fields<br/>Structured LLM output]
    EXTRACT --> ROUTING{check_routing}
    ROUTING -->|Mismatch| HUMAN[human_review<br/>Interrupt for routing note]
    HUMAN --> REVIEWED([Routing review recorded])
    ROUTING -->|Match| PATIENT{validate_patient}
    PATIENT -->|Missing fields| MISSING[missing_information]
    PATIENT -->|Valid| INSURANCE{validate_insurance}
    INSURANCE -->|Missing fields| MISSING
    MISSING --> INCOMPLETE([Needs information])
    INSURANCE -->|Valid| SELECT_SKILL

    subgraph CLINICAL[clinical_requirements subgraph]
        SELECT_SKILL[select_skill] --> LOAD_SKILL[load_skill]
        LOAD_SKILL --> SELECT_REFS[select_references<br/>LLM]
        SELECT_REFS --> LOAD_REFS[load_references]
        LOAD_REFS --> COMPILE[compile_requirements]
        COMPILE --> FINDINGS[extract_requirement_values<br/>LLM]
    end

    FINDINGS --> REVIEW[review_referral_packet<br/>Interrupt for editable findings and decision]
    REVIEW -->|Question or missing name| CHAT[Review chat]
    CHAT --> REVIEW
    REVIEW -->|Approve| APPROVED([Referral approved])
    REVIEW -->|Reject| REJECTED([Referral rejected])

    classDef decision fill:#fff7d6,stroke:#ca8a04,color:#422006;
    classDef attention fill:#ffedd5,stroke:#ea580c,color:#7c2d12;
    classDef success fill:#dcfce7,stroke:#16a34a,color:#14532d;
    class CLASSIFY,ROUTING,PATIENT,INSURANCE decision;
    class NOT_REFERRAL,INCOMPLETE,REVIEWED,REJECTED attention;
    class APPROVED success;
```

## How Stream runs intake

[Agent Server](../langgraph.json) exposes one assistant,
[`stream_agent`](../src/referral_intake/stream_agent.py). Each chat has a thread
ID and accepts one PDF. Attaching a file makes it available to the agent.
If the task is unclear, Stream asks what to do.

The [intake tool](../src/referral_intake/tools.py) reads the attachment from
message metadata, checks its path against the thread workspace, and runs the
[graph](../src/referral_intake/graph.py) in the same thread. Subsequent calls
reuse the completed result. Stream can answer questions from that result and
the parsed document, or display a read-only summary or findings card.

## Branches and outcomes

| Check | What happens |
| --- | --- |
| [Document classification](../src/referral_intake/classification.py) | OpenAI Decisions scores referral intent from Markdown. A probability of 0.65 or lower ends intake with `not_referral_document`. Parsing or API errors fail the run. |
| Routing | A mismatch pauses for a routing note. Submitting it ends intake with `human_reviewed`. |
| Patient and insurance | The first failed check ends intake with `needs_information`. Missing patient details skip the insurance check. Follow-up chat cannot change the result or approve the packet. |
| Clinical requirements | The [subgraph](../src/referral_intake/clinical_requirements/graph.py) loads the knee skill. Navigator selects references, code compiles their requirements, and Navigator extracts supporting findings. Clinical gaps go to the coordinator for review. |
| Final review | The coordinator can edit findings and record a named decision. The outcome becomes `referral_approved` or `referral_rejected`. |

## Progress and review

The tool streams public field changes through `referral_delta` and milestones
through `referral_progress`. The frontend renders progress and uses LangGraph
interrupts to display the appropriate review form. Raw Markdown and intermediate
clinical data stay out of public referral snapshots.

During [clinical review](../src/referral_intake/nodes.py), the coordinator can
ask questions about the packet without restarting intake. Review chat uses the
referral and source text. A question keeps review open. An explicit approval or
rejection requires the coordinator’s name from the form or conversation.
The thread remains in `processing` until the decision is recorded.

## Persistence and files

Agent Server stores threads and checkpoints in PostgreSQL. The
[Docker configuration](../compose.local.yml) mounts the separate
`referral-workspaces` volume at `/workspace`. Keep both volumes to preserve
the conversation and its files.

| Path under `/workspace/<thread-uuid>/` | Contents |
| --- | --- |
| `source.pdf` | Original upload |
| `.source.md` | Parsed document for follow-up questions |
| `<thread-uuid>.json` | Public referral snapshot written at clinical review and updated after the decision |
| `resources/` | Generated FHIR R5 files named `patient.json`, `service-request.json`, and `document-reference.json` |

Filesystem tools use the thread directory as their root. Shell commands start
there and can access the wider API container filesystem.

## FHIR export

After review, ask Stream to generate or regenerate resources from the snapshot.
Packets that stop before clinical review lack this snapshot. Set
`STREAM_FRONTEND_URL` before starting Docker if the browser-facing origin differs
from `http://localhost:3000`. The [generator](../src/referral_intake/fhir.py)
uses this origin for the PDF link in DocumentReference.

Next.js fetches JSON files from the API and caches them under
`data/outputs/<thread-uuid>/resources/` in the repository. Select a filename
in chat or under **Outputs** in the referral viewer to preview and download it.
