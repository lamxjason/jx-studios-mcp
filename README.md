# Jx Studios Studio AI MCP Server

Give **ChatGPT, Claude, Cursor, Windsurf, Gemini, or Grok** instant access to **15,341 100% human-made studio recordings** (24-bit WAV melody loops, drums, 808s, vocals, MIDI chords, and synth presets) across 9 flagship sound kits for hip-hop, R&B, trap, drill, deep house, film scoring, and game audio.

Zero AI-generated audio slop: every WAV stem is recorded and mixed by real musicians. Studio AI searches, matches keys/BPM via the Camelot wheel, arranges stems, and mixes playable starter previews live.

## Zero-Install Remote MCP (Recommended)

Connect directly to the hosted Streamable HTTP endpoint — **works instantly with zero login** for searching, auditioning, and composing 4-bar starter beats (`compose_beat` & `create_sound_palette`):

```json
{
  "mcpServers": {
    "jx-studios": {
      "url": "https://jxstudios.ca/api/mcp"
    }
  }
}
```

- **Endpoint:** `https://jxstudios.ca/api/mcp` (Streamable HTTP, JSON-RPC 2.0, MCP `2025-03-26`)
- **Discovery:** `https://jxstudios.ca/.well-known/mcp.json`
- **Auth (Optional for Previews / Required for Full Commercial Stems):** OAuth 2.1 + PKCE (`https://jxstudios.ca/.well-known/oauth-authorization-server`) or Bearer token from `https://jxstudios.ca/account`
- **Docs & Live Composer:** `https://jxstudios.ca/mcp`

## Local stdio Bridge & DAW Folder Sync

Drop licensed stems straight into FL Studio, Ableton Live, Logic Pro, or your game project folder:

```bash
npx -y github:lamxjason/jx-studios-mcp --token jxs_mcp_YOUR_TOKEN --daw-dir "~/Music/Jx Studios"
```

## 11 Live MCP Tools

1. `search_sounds` — Filter 15,341 studio files by BPM (including half/double-time), key, Camelot code, genre, mood, instrument, stem type, and royalty-free filter.
2. `get_kit_summary` — Inspect kit inventory and commercial clearance status across all 9 kits.
3. `preview_sound` — Stream a 12-second MP3 audition for any studio stem.
4. `match_harmonic_stems` — Find Camelot-wheel harmonically compatible loops, drums, and vocals.
5. `analyze_reference_bpm_key` — Detect BPM, half/double-time tempo, musical key, and Camelot code.
6. `compose_beat` — Mix harmonically matched human-made stems server-side (`trap`, `rnb`, `house`, `cinematic`) into an instant playable stereo WAV + `/play` browser player.
7. `create_sound_palette` — Build a cohesive 2-to-4-scene audio palette for games, films, or albums.
8. `transpose_midi` — Transpose licensed `.mid` files while preserving GM drum channel 9.
9. `fetch_licensed_asset` — Issue signed download URLs for owned stems with forensic receipt watermarking.
10. `build_session_pack` — Assemble a harmonically locked ZIP bundle + `LICENSE_PROOF.json`.
11. `generate_license_proof` — Issue verifiable commercial license receipts (`https://jxstudios.ca/api/license/verify`).

Local bridge also adds `save_sound_to_daw` and `sync_session_pack`.

## Licensing

- 8 of 9 Jx Studios kits are **100% royalty-free** for commercial music, film, YouTube, and game audio with one-time ownership (zero subscriptions).
- `guest-house-samples` requires standard third-party sample clearance for commercial distribution and is automatically excluded from clearance-free packs by default.

## License

MIT — see [LICENSE](./LICENSE).
