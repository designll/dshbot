# Review Desk

Review Desk sits beside the upstream Router. Workers still own their Tickets and the Router still controls admission, routing and replies. The Desk persists each observed worker report as a separate review case, so progress across conversations can be inspected without loading all worker transcripts into the Router context.

## Report and review flow

1. A worker's `orchestrator_report` records its report and a Review Desk case in the same Store transaction. Executor failures are reconciled when the review queue is read.
2. `orchestrator_read reviews` lists the latest case of each Ticket, urgent and unassessed first. `review-history/<ticket-id>` keeps previous reviews. `review/<id>` identifies the exact report; `ticket/<id>/result` and source resources hold supporting evidence.
3. The Router records `pass`, `revise` or `escalate` with `orchestrator_review` using `operation: assess`. A pass requires at least one evidence reference. The case cannot be assessed after a newer report replaces it. A revise verdict can be followed by the existing `orchestrator_ticket_note` for an open Ticket.
4. A person can give a different verdict in the panel's **Review** tab or through the loopback management API. Human feedback takes precedence and creates a durable relay to the Router, which can inspect the ticket and act on the correction. The Router may distill one or more human-labelled cases with `orchestrator_review` using `operation: propose`, and a person may write a practice with their feedback. All such practices start as proposals and have no effect until a person activates them. Activation or retirement sends a durable Router notice. Active practices are included in the Router's `reviews` resource before subsequent reviews.
5. Routine progress creates a coalesced Router notice. Telegram publishes only a `pass` verdict for the exact latest progress report; a later human correction takes precedence before publication. Final replies still use the Router's existing reply gate.
6. Every minute, the Desk checks live Tickets. It gives the Router one notice per update when an idle worker has been silent for 10 minutes or a working worker has not updated its Ticket for 30 minutes. Queued work and work waiting on a person are excluded. The notice links to the Ticket; the Router decides whether to request status or ask a person to act.
7. `reviews` includes calibration counts and recent cases where the Router's verdict differed from the person's. The Review panel shows the same comparison, so a person can inspect corrections instead of assuming that a proposed practice improved decisions.

This is an auditable learning loop, not model self-modification. Worker text cannot change Policy, prompts or practice activation. Cases and practice decisions persist in the same SQLite Store as Tickets.

The separation between a coordinator and worker contexts follows the [LangGraph Supervisor](https://github.com/langchain-ai/langgraph-supervisor-py) pattern. Its current guidance favors explicit tools for handoffs and context control. The report queue also draws on [async-deep-agents](https://github.com/langchain-ai/async-deep-agents/blob/main/docs/how-it-works.md), which uses stable background job identities and explicit status checks; dbot keeps its existing Ticket and Session identities instead of adopting that runtime.

## Management API

The API requires the existing same-origin management header on the loopback DSH web server. Routes:

- `GET /orchestrator/api/reviews?limit=50`
- `GET /orchestrator/api/review-calibration`
- `GET /orchestrator/api/reviews/<id>`
- `GET /orchestrator/api/tickets/<id>/reviews`
- `POST /orchestrator/api/reviews/<id>/feedback` with `{ "verdict": "revise", "reason": "...", "evidence": ["..."], "practice": "..." }`. The practice field is optional.
- `GET /orchestrator/api/review-practices`
- `POST /orchestrator/api/review-practices/<id>/decision` with `{ "state": "active" }` or `"retired"`.

## Next integration points

The server currently has one Worker slot and is awaiting the owner's Telegram bot, model credential and GitHub agent setup before live end-to-end testing. The stale thresholds are fixed in code for now; a future settings block can make them deployment specific.
