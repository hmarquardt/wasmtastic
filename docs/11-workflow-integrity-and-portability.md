# Workflow Integrity Verification, Digital Signatures & Portability

> **Applies to:** AgentForge (`.aflow.json`) and future WASMtastic declarative workflows.

These three properties solve **different problems** and should never be conflated:

| Property | What It Guarantees | What It Does **NOT** Guarantee | Status in AgentForge MVP |
| :--- | :--- | :--- | :--- |
| **Integrity Verification** (`sha256-...` digests) | Confirms that a capability module or workflow output artifact has not been accidentally corrupted or silently modified relative to the pinned hash. | Does **not** prove *who* authored the workflow or whether it is trustworthy against a malicious author who rewrites both the code and its hash. | **Implemented** — Every `.aflow.json` step pins its capability ID, semver, and SHA-256 digest against the closed registry; every execution emits a deterministic output SHA-256 checksum. |
| **Digital Signatures** (Ed25519 / Web Crypto / Sigstore / Cosign) | Cryptographically binds a workflow or capability module to a verified publisher identity or human approver key, proving authenticity and non-repudiation across organizations. | Does **not** prevent a legitimate signed workflow from containing a business-logic mistake if the author configured the wrong tolerance. | **Deferred (Phase 2+)** — Clearly out of scope for MVP to avoid premature PKI/key-management complexity before workflow semantics stabilize. |
| **Workflow Portability** (`.aflow.json`) | Allows a human-readable, versioned workflow DAG to be exported, stored in Git/disk, shared across browsers/machines, and replayed deterministically without repeated paid AI inference. | Does **not** guarantee identical execution on an untrusted host unless the host implements the same closed capability semantics and exact integer-cent arithmetic. | **Implemented** — Plain JSON DAG with explicit `runContext`, canonical sorting, integer-cent math, and post-run invariants. Forward-compatible with future Wasmtime / Microsoft Wassette runners. |
