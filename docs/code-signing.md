# Code Signing Analysis (v1.0 Item 7)

> **Status:** Research & recommendation only — **no applications or sign-ups submitted**.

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
   - Publish the release candidates (currently **`v1.0.0-rc.4`**) unsigned as a GitHub Pre-Release with `SHA256SUMS.txt` and clear SmartScreen instructions (*"More info → Run anyway"*).
   - Once the public repo `joel-devbox/voice-assist-for-verseview` is live with `PRIVACY.md`, `SECURITY.md`, `LICENSE` (Apache-2.0), and `.github/workflows/ci-release.yml`, apply to **SignPath Foundation** (requires the public repo URL to exist first).
   - Add the SignPath signing step to `.github/workflows/ci-release.yml` for **`v1.0.0`** final.
   - *(Fallback: if SignPath review takes too long or you want instant day-1 SmartScreen trust for a broader launch, **Azure Artifact Signing** at ~$10/mo is the cleanest paid fallback.)*
