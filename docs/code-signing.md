# Code Signing Analysis (v1.0 Item 7)

> **Status (2026-12-15):** the SignPath Foundation application was **declined — "project too new / not enough users or reputation"**. Nothing else has been purchased. The release candidates stay unsigned for now; the steps below reduce the Windows warning without a certificate, and we re-apply later.

## What we do while unsigned (free)
1. **Published hashes and CI builds:** every release has `SHA256SUMS.txt` and is built by the public repo's GitHub Actions workflow, so anyone can verify the file.
2. **`winget` package** (`winget install JoelJames.VoiceAssistForVerseVIEW`, once accepted): manifests are in [`packaging/winget/`](../packaging/winget/). A pull request adding them to Microsoft's public package list was opened on 2026-12-15: https://github.com/microsoft/winget-pkgs/pull/507571 (from the fork `joel-devbox/winget-pkgs`). **This only adds a listing; it changes no Microsoft code.** The Microsoft CLA was signed for the `joel-devbox` GitHub account (comment `@microsoft-github-policy-service agree`, with the owner's confirmation). Status: **open, waiting for Microsoft's automatic validation and possible review**; Microsoft can refuse it (pre-release, unsigned installer). Benefits: one-line install, an installer scan by Microsoft, and normally no SmartScreen "unknown publisher" page (winget downloads and hash-checks the file itself; not yet tested for this installer). The manifest's silent switches skip the large model download (the app offers it on first use). Each new release needs a new manifest/PR (can be automated later); the PR is harmless to close.
3. **Microsoft Defender / SmartScreen submission (owner action, about 5 minutes per release):** sign in at https://www.microsoft.com/en-us/wdsi/filesubmission , choose **Software developer**, upload `VoiceAssist-for-VerseVIEW-<version>-Setup.exe`, select *"I believe this file is safe"*, and give the GitHub release URL as the product page. This tells Microsoft the file is legitimate and speeds up reputation.
4. **VirusTotal:** upload the Setup.exe to https://www.virustotal.com once per release and keep the report link in the release notes (a clean report reassures churches' IT volunteers and shows false positives early).
5. **Release hygiene that builds SmartScreen reputation:** keep the same installer name, the same publisher information and the same download URL pattern; reputation accumulates per file hash and per signing certificate, so downloads from the release page (not re-hosted copies) count.

## When to re-apply or buy a certificate
- **SignPath Foundation (free):** re-apply when the project has several releases, a visible user base (stars, downloads, issues answered) and ideally a stable `v1.0.0`. Their conditions: OSI licence, no proprietary components, actively maintained, already released in the form to be signed, documented on the download page.
- **Microsoft Store (about $19 one-time for an individual developer):** Microsoft signs the package and there is no SmartScreen warning, but it needs an MSIX package and store review.
- **Azure Artifact Signing (about $10/month):** instant SmartScreen-friendly signatures; identity validation is limited to certain countries (check eligibility before paying).
- **Commercial or open-source certificates from a certificate authority (about 50-300 GBP a year):** not free and not one-off.
- **Self-signed certificates do not help:** Windows still warns.

## Original comparison

> *The comparison below is the original research (before the SignPath decision above).*

Unsigned Windows installers (`Setup.exe`, `VoiceAssist.exe`) trigger **Microsoft Defender SmartScreen** warnings ("Windows protected your PC"), which is the #1 support hurdle for church AV volunteers.

## Comparison: SignPath Foundation vs Azure Artifact Signing

| Criterion | **SignPath Foundation** (Free OSS Program) | **Azure Artifact Signing** (formerly Trusted Signing) |
|---|---|---|
| **Cost** | **$0 / year** (free for eligible open-source projects) | **~$9.99 / month** (Basic tier, 5,000 signatures/mo) + Azure subscription |
| **Eligibility** | Public, OSI-approved open-source repo (**Apache-2.0 qualifies**), non-commercial/community benefit, reproducible CI builds from GitHub Actions | Requires **Individual Identity Validation** (available in US/Canada/EU/UK — check current country availability) **or** registered legal organization (3+ years history) |
| **SmartScreen Reputation** | High trust via SignPath Foundation EV/OV certificate (reputation builds rapidly across releases) | **Immediate SmartScreen trust** (Microsoft-issued short-lived certificates, zero SmartScreen warning from download #1) |
| **GitHub Actions Integration** | Official `signpath/github-action-submit-signing-request` action; supports approval gates & reproducible build verification | Official `azure/artifact-signing-action` action; fast automated signing in CI |
| **What It Needs From the Public Repo** | 1. Public GitHub repo with OSI license (`Apache-2.0`)<br>2. Clear Privacy Policy (`PRIVACY.md`) & Code Signing Policy notice in `README.md`<br>3. Reproducible GitHub Actions build workflow (`.github/workflows/ci-release.yml`)<br>4. Manual maintainer approval step before signing | 1. Azure account + Artifact Signing account<br>2. Identity verification (individual government ID or org DUNS/tax docs)<br>3. Service Principal / OIDC federated credential in GitHub Actions |
| **Lead Time** | ~1–3 weeks for foundation review & onboarding | ~1–5 days once identity verification passes |

## Recommendation
1. **Recommended path:** **SignPath Foundation** (free for Apache-2.0 open-source projects — **$0 ongoing cost**, ideal for a free church community tool).
2. **Launch sequence:**
   - Publish the release candidates (currently **`v1.0.0-rc.5`**) unsigned as a GitHub Pre-Release with `SHA256SUMS.txt` and clear SmartScreen instructions (*"More info → Run anyway"*).
   - Once the public repo `joel-devbox/voice-assist-for-verseview` is live with `PRIVACY.md`, `SECURITY.md`, `LICENSE` (Apache-2.0), and `.github/workflows/ci-release.yml`, apply to **SignPath Foundation** (requires the public repo URL to exist first).
   - Add the SignPath signing step to `.github/workflows/ci-release.yml` for **`v1.0.0`** final.
   - *(Fallback: if SignPath review takes too long or you want instant day-1 SmartScreen trust for a broader launch, **Azure Artifact Signing** at ~$10/mo is the cleanest paid fallback.)*
