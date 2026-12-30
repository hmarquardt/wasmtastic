# WASMtastic License Proposal — MIT-NC / No Claude

> **Status: PROPOSED — NOT ADOPTED. No `LICENSE` file is committed.**  
> The owner's stated preference is **MIT-NC / No Claude**. That is not a standard
> OSI license and no canonical text exists in the owner's repositories. The exact
> draft below is presented for final owner approval. It must not be silently
> replaced by MIT, Apache-2.0, or a conventional noncommercial license.

## 1. Exact Proposed License Text

```text
WASMtastic Noncommercial License (MIT-NC / No Claude), Version 1.0
Copyright (c) 2026 Hank Marquardt. All rights reserved.

This license is a modified MIT License with noncommercial and No Claude
restrictions. It is not the standard MIT License and is not an OSI-approved
open-source license.

1. GRANT. Subject to the conditions below, permission is hereby granted, free
of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software for
Noncommercial Use only, including the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or create derivative works of the
Software, subject to the following conditions.

2. NONCOMMERCIAL USE. "Noncommercial Use" means use for personal, educational,
research, or other purposes that are not primarily intended for or directed
toward commercial advantage or monetary compensation. Noncommercial Use
excludes, without limitation: (a) use by or for a for-profit entity in its
business operations, including internal business use; (b) incorporation into a
product or service offered for a fee, subscription, or advertising support;
(c) use in providing paid services or consulting; and (d) any other use that
generates revenue or commercial advantage. Any commercial use requires a
separate written commercial license from the copyright holder.

3. NO CLAUDE / ANTHROPIC RESTRICTION. Without prior written permission from
the copyright holder, you may not: (a) use, run, copy, modify, distribute,
sublicense, or create derivative works of the Software by or for Anthropic PBC,
or in connection with any Anthropic product or service, including Claude and
Claude Code; or (b) use the Software, or any portion of it, as input, context,
training data, fine-tuning data, evaluation data, or a retrieval corpus for
Claude or any other Anthropic model or product. This restriction applies to
the Software and to any derivative work.

4. NOTICE. The above copyright notice, this permission notice, and the
third-party notices referenced in Section 6 must be included in all copies or
substantial portions of the Software.

5. NO TRADEMARK LICENSE. This license does not grant permission to use the
trade names, trademarks, service marks, or product names of the copyright
holder or Elastic Banana, except as required for reasonable and customary use
in describing the origin of the Software and reproducing the content of this
notice.

6. THIRD-PARTY COMPONENTS. Third-party components included with or distributed
alongside the Software remain under their own licenses and copyright notices.
Nothing in this license replaces, restricts, or expands the rights granted by
those third-party licenses. In particular, self-hosted font files distributed
with the site remain under the SIL Open Font License 1.1.

7. TERMINATION. Any use of the Software that breaches this license terminates
your rights under this license automatically. Upon termination you must cease
all use and distribution of the Software and derivative works.

8. DISCLAIMER OF WARRANTY. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY
OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE
OR OTHER DEALINGS IN THE SOFTWARE.

9. LIMITATION OF LIABILITY. TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW,
IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY
INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES, OR FOR
LOSS OF PROFITS, REVENUE, DATA, OR GOODWILL, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGES.

10. COMMERCIAL LICENSING. Commercial licenses and written exceptions may be
obtained by contacting the copyright holder.
```

## 2. Implications and Open Questions Before Adoption

1. **Not open source.** The noncommercial restriction makes this a
   source-available / noncommercial license, not OSI-approved open source. It
   cannot be combined with OSI-only assumptions or described as "MIT".
2. **Business-use conflict.** WASMtastic includes small-business automation
   (AgentForge). The draft's definition of Noncommercial Use excludes internal
   for-profit business use, which would prevent the intended audience from
   using the tools commercially without a separate license. The owner must
   decide whether small-business internal use is permitted or requires a
   commercial license.
3. **"No Claude" scope.** The draft prohibits Anthropic/Claude use and Claude
   model ingestion. It does **not** prohibit all AI/ML training or all AI coding
   agents. Confirm whether the owner intends: (a) only Anthropic/Claude,
   (b) all generative-AI training/ingestion, or (c) also prohibition on AI
   coding agents modifying the repository. Wider restrictions are harder to
   enforce and may conflict with the owner's own tooling.
4. **Enforceability.** Field-of-use and noncommercial restrictions are
   enforceable in many jurisdictions but fact-specific; "noncommercial" is
   ambiguous and the "No Claude" clause may be difficult to detect or prove.
   This is not legal advice; counsel should review before adoption.
5. **Existing rights.** Until a `LICENSE` is committed, the repository remains
   all rights reserved by default (aside from GitHub's terms permitting viewing
   and forking). The draft grants limited rights only if adopted.
6. **Third-party notices.** The built site ships self-hosted WOFF2 fonts
   (`@fontsource/syne`, `@fontsource/archivo`, `@fontsource/space-mono`) under
   the SIL Open Font License 1.1; a `THIRD-PARTY-NOTICES` file and OFL license
   text should accompany adoption. Dev/build dependencies (`wabt`, `wrangler`,
   Pillow, Playwright) keep their own licenses and are not relicensed here.
7. **Copyright holder identity.** The draft uses "Hank Marquardt"; confirm
   whether the holder line should instead be "Elastic Banana" or another legal
   entity.
8. **Package/extraction impact.** `@wasmtastic/ai-runtime` is provisionally
   intended for reuse by other owner projects; the same license (or a separate
   license) must be chosen before extraction.

**Adoption action (only after explicit owner approval):** commit the approved
text as `LICENSE`, add `THIRD-PARTY-NOTICES`, update `README.md` and ADR-008,
and have counsel confirm the final wording.
