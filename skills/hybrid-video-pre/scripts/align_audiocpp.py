#!/usr/bin/env python3
"""
align_audiocpp.py (V3) — 调用本机 audio.cpp (Qwen3-ForcedAligner-0.6B-GGUF + 原生 Qwen3-ASR 联合锚定)
产出 0.01s 声学词级强制对齐与零漂移 01_input/words.json。

真实工程边界（经模型内嵌 config.json 与实测核定）：
  - Qwen3-ForcedAligner-0.6B 编码器位置上限 max_source_positions = 1500（每 token 80ms），
    因此在 audio.cpp 中裸调 --task align 的真实单次硬上限为 120.0 秒（实测 115s 通过，120s 报错）。
  - 并非 30 秒上限！因此：
    1) 时长 <= 110.0s：单次直通 --task align，零切块、零额外开销、100% 保留原稿专有名词；
    2) 时长 >  110.0s：先用 audio.cpp 原生单命令 qwen3_asr + qwen3_asr.forced_aligner_model_path
       （内置分块支持任意时长）取得全片真实声学词时间，再用 SequenceMatcher 映射回 script_final.md 句边界，
       仅在句间静音中点按 <= 95.0s 做极少次切块（3 分钟音频只切 1 刀），最后交 --task align 做原稿专词精对齐；
    3) 严禁静默退化为“按字数比例盲切块”（会导致切块边界 1-2.5s 字幕滞后）：若 >110s 且既无 ASR 模型又无
       --seed-words，默认直接报错退出（除非显式传 --allow-ratio-fallback）。

路径解析优先级（零本机硬编码）：
  1. 命令行参数 --cli / --model / --asr-model
  2. 环境变量 AUDIOCPP_CLI / AUDIOCPP_ALIGNER_MODEL / AUDIOCPP_ASR_MODEL
  3. 用户本机配置文件 ~/.config/crisp-script-vo/paths.json
  4. 系统 PATH 中的 audiocpp_cli 或 ~/audio.cpp/

用法:
  python align_audiocpp.py --audio <voice.wav> --script <script_final.md> --out <words.json> [--seed-words <seed.json>]
"""

import argparse
import difflib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

ALIGN_SR = 16000
DIRECT_MAX_SEC = 110.0     # 安全低于 audio.cpp 实测 120.0s (1500 tokens * 80ms) 上限
DEFAULT_CHUNK_SEC = 95.0   # 超长音频按句间静音切块上限（3分钟仅切1刀）
_BIN_NAME = "audiocpp_cli.exe" if os.name == "nt" else "audiocpp_cli"


def _load_local_cfg() -> dict:
    for rel in ((".config", "hybrid-video", "paths.json"), (".config", "crisp-script-vo", "paths.json")):
        cfg = Path.home().joinpath(*rel)
        if cfg.exists():
            try:
                return json.loads(cfg.read_text(encoding="utf-8-sig"))
            except Exception:
                continue
    return {}


_LOCAL_CFG = _load_local_cfg()


def _resolve_default_cli() -> Path:
    val = os.environ.get("AUDIOCPP_CLI") or _LOCAL_CFG.get("AUDIOCPP_CLI")
    if val:
        return Path(val).expanduser()
    found = shutil.which("audiocpp_cli")
    if found:
        return Path(found)
    return Path.home() / "audio.cpp" / _BIN_NAME


def _resolve_default_model(env_key: str, rel_subpath: str, cli_path: Path) -> Path:
    val = os.environ.get(env_key) or _LOCAL_CFG.get(env_key)
    if val:
        return Path(val).expanduser()
    return cli_path.parent / "models" / rel_subpath


DEFAULT_CLI = _resolve_default_cli()
DEFAULT_MODEL = _resolve_default_model(
    "AUDIOCPP_ALIGNER_MODEL",
    "Qwen3-ForcedAligner-0.6B-GGUF/qwen3-forced-aligner-0.6b-q8_0.gguf",
    DEFAULT_CLI,
)
DEFAULT_ASR_MODEL = _resolve_default_model(
    "AUDIOCPP_ASR_MODEL",
    "Qwen3-ASR-1.7B-GGUF/qwen3-asr-1.7b-q8_0.gguf",
    DEFAULT_CLI,
)


def probe_audio_info(path: Path) -> tuple[float, int]:
    out = subprocess.check_output([
        "ffprobe", "-v", "error", "-print_format", "json",
        "-show_format", "-show_streams", str(path)
    ], text=True)
    j = json.loads(out)
    dur = round(float(j["format"]["duration"]), 3)
    sr = ALIGN_SR
    for s in j.get("streams", []):
        if s.get("codec_type") == "audio" and s.get("sample_rate"):
            sr = int(s["sample_rate"])
            break
    return dur, sr


def normalize_with_map(text: str):
    chars = []
    idx_map = []
    for i, ch in enumerate(text):
        if re.match(r"[\u4e00-\u9fffA-Za-z0-9]", ch):
            chars.append(ch.lower())
            idx_map.append(i)
    return "".join(chars), idx_map


def run_native_asr_anchor(cli: Path, asr_model: Path, aligner_model: Path, backend: str, audio_path: Path, input_sr: int, tdir: Path):
    """Run ONE native audio.cpp qwen3_asr + forced_aligner_model_path pass over arbitrary-length audio."""
    out_words = tdir / "anchor_words.json"
    out_txt = tdir / "anchor_text.txt"
    cmd = [
        str(cli),
        "--task", "asr",
        "--family", "qwen3_asr",
        "--model", str(asr_model),
        "--backend", backend,
        "--session-option", f"qwen3_asr.forced_aligner_model_path={aligner_model}",
        "--request-option", "return_timestamps=true",
        "--request-option", "audio_chunk_mode=fixed",
        "--request-option", "audio_chunk_duration_sec=30",
        "--request-option", "clamp_timestamps_to_audio=true",
        "--audio", str(audio_path),
        "--language", "Chinese",
        "--text-out", str(out_txt),
        "--words-out", str(out_words),
    ]
    if backend == "cuda":
        cmd.extend(["--session-option", "perf_mode=cuda_perf"])

    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0 or not out_words.exists():
        raise RuntimeError(f"native qwen3_asr anchor failed (rc={res.returncode}): {res.stderr[-500:]}")

    raw = json.loads(out_words.read_text(encoding="utf-8"))
    words = []
    for tok in raw:
        w = str(tok.get("word", "")).strip()
        if not w:
            continue
        s = round(float(tok["start_sample"]) / input_sr, 3)
        e = round(float(tok["end_sample"]) / input_sr, 3)
        words.append({"word": w, "start": s, "end": max(s, e)})
    return words


def anchor_lines_from_asr_words(lines: list[str], asr_words: list[dict], duration: float) -> list[dict]:
    """Map native ASR word timestamps onto verbatim script_final.md lines via SequenceMatcher."""
    asr_chars = []
    asr_times = []
    for w in asr_words:
        nw = re.sub(r"[^\w\u4e00-\u9fff]+", "", w["word"]).lower()
        for ch in nw:
            asr_chars.append(ch)
            asr_times.append((w["start"], w["end"]))
    asr_str = "".join(asr_chars)

    script_norms = [re.sub(r"[^\w\u4e00-\u9fff]+", "", ln).lower() for ln in lines]
    script_concat = "".join(script_norms)
    if not asr_str or not script_concat:
        raise RuntimeError("ASR anchor or script text is empty")

    sm = difflib.SequenceMatcher(None, script_concat, asr_str, autojunk=False)
    blocks = sm.get_matching_blocks()

    def map_script_char_to_asr_idx(pos: int) -> int:
        prev_a, prev_b = 0, 0
        for a, b, sz in blocks:
            if pos < a:
                ratio = (pos - prev_a) / max(1, a - prev_a)
                return max(0, min(len(asr_times) - 1, int(round(prev_b + ratio * (b - prev_b)))))
            if a <= pos < a + sz:
                return max(0, min(len(asr_times) - 1, b + (pos - a)))
            prev_a, prev_b = a + sz, b + sz
        return len(asr_times) - 1

    anchored = []
    acc = 0
    for idx, (ln, sn) in enumerate(zip(lines, script_norms), 1):
        if not sn:
            t_cur = anchored[-1]["end"] if anchored else 0.0
            anchored.append({"line_no": idx, "text": ln, "start": t_cur, "end": t_cur})
            continue
        i0 = map_script_char_to_asr_idx(acc)
        i1 = map_script_char_to_asr_idx(acc + len(sn) - 1)
        acc += len(sn)
        s_t = asr_times[i0][0]
        e_t = max(s_t, asr_times[i1][1])
        anchored.append({"line_no": idx, "text": ln, "start": round(s_t, 3), "end": round(min(duration, e_t), 3)})
    return anchored


def plan_sentence_chunks(anchored_lines: list[dict], duration: float, max_chunk_sec: float) -> list[dict]:
    """
    Pack whole verbatim sentences into <= max_chunk_sec windows, cutting strictly
    at the midpoint of inter-sentence silence so NO sentence is ever clipped.
    """
    chunks = []
    cur = []
    chunk_start = 0.0
    for idx, item in enumerate(anchored_lines):
        if cur and (item["end"] - chunk_start) > max_chunk_sec:
            prev_end = cur[-1]["end"]
            next_start = item["start"]
            # Midpoint of clean silence between prev sentence and next sentence
            cut = round(max(chunk_start + 1.0, min(duration - 0.1, (prev_end + next_start) / 2.0)), 3)
            chunks.append({"lines": cur, "start": chunk_start, "end": cut})
            cur = [item]
            chunk_start = cut
        else:
            cur.append(item)
    if cur:
        chunks.append({"lines": cur, "start": chunk_start, "end": duration})
    return chunks


def run_align_chunk(cli: Path, model: Path, backend: str, chunk_wav: Path, text: str, out_json: Path):
    cmd = [
        str(cli),
        "--task", "align",
        "--family", "qwen3_forced_aligner",
        "--model", str(model),
        "--backend", backend,
        "--request-option", "clamp_timestamps_to_audio=true",
        "--audio", str(chunk_wav),
        "--text", text,
        "--language", "Chinese",
        "--words-out", str(out_json),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0 or not out_json.exists():
        raise RuntimeError(f"audiocpp_cli align failed (rc={res.returncode}): {res.stderr[-500:]}")
    return json.loads(out_json.read_text(encoding="utf-8"))


def map_chunk_words_to_lines(chunk_lines: list[dict], aligned_tokens: list[dict], offset_sec: float):
    words = []
    for tok in aligned_tokens:
        w = str(tok.get("word", "")).strip()
        if not w:
            continue
        s = round(offset_sec + float(tok["start_sample"]) / ALIGN_SR, 2)
        e = round(offset_sec + float(tok["end_sample"]) / ALIGN_SR, 2)
        words.append({"word": w, "start": s, "end": max(s, e)})

    segments = []
    pos = 0
    n = len(words)
    for item in chunk_lines:
        target = re.sub(r"[^\w\u4e00-\u9fff]+", "", item["text"]).lower()
        seg_start = words[pos]["start"] if pos < n else round(offset_sec, 2)
        consumed = ""
        last_pos = pos
        while pos < n and len(consumed) < len(target):
            consumed += re.sub(r"[^\w\u4e00-\u9fff]+", "", words[pos]["word"]).lower()
            last_pos = pos
            pos += 1
        seg_end = words[min(last_pos, n - 1)]["end"] if n > 0 else seg_start
        segments.append({
            "id": f"s{item['line_no']:02d}",
            "text": item["text"],
            "start": seg_start,
            "end": max(seg_start, seg_end),
        })
    return words, segments


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", required=True)
    ap.add_argument("--script", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--seed-words", default=None, help="Optional trusted words.json with sentence timestamps")
    ap.add_argument("--cli", default=str(DEFAULT_CLI))
    ap.add_argument("--model", default=str(DEFAULT_MODEL))
    ap.add_argument("--asr-model", default=str(DEFAULT_ASR_MODEL))
    ap.add_argument("--no-asr", action="store_true", help="Disable native Qwen3-ASR anchoring")
    ap.add_argument("--allow-ratio-fallback", action="store_true", help="Explicitly allow risky char-ratio chunking when >110s and no ASR/seed available")
    ap.add_argument("--backend", default="cuda")
    ap.add_argument("--max-chunk-sec", type=float, default=DEFAULT_CHUNK_SEC)
    args = ap.parse_args()

    audio_path = Path(args.audio)
    script_path = Path(args.script)
    out_path = Path(args.out)
    cli_path = Path(args.cli)
    model_path = Path(args.model)
    asr_model_path = Path(args.asr_model)

    if not cli_path.exists():
        raise SystemExit(f"[ERROR] 未找到 audio.cpp CLI: {cli_path}（请设置 AUDIOCPP_CLI / ~/.config/crisp-script-vo/paths.json 或传 --cli）")
    if not model_path.exists():
        raise SystemExit(f"[ERROR] 未找到 Qwen3-ForcedAligner 模型: {model_path}（请设置 AUDIOCPP_ALIGNER_MODEL 或传 --model）")

    raw_script = script_path.read_text(encoding="utf-8-sig").replace("\r\n", "\n").strip()
    lines = [ln.strip() for ln in raw_script.split("\n") if ln.strip()]
    duration, input_sr = probe_audio_info(audio_path)

    all_words = []
    all_segments = []
    anchor_ref = None

    with tempfile.TemporaryDirectory() as td:
        tdir = Path(td)

        if duration <= min(DIRECT_MAX_SEC, args.max_chunk_sec + 15.0):
            # Case 1: Single-pass direct alignment (<= 110s, zero chunking, zero drift!)
            provenance_mode = "direct-single-pass Qwen3-ForcedAligner-0.6B"
            chunks = [{
                "lines": [{"line_no": i, "text": ln, "start": 0.0, "end": duration} for i, ln in enumerate(lines, 1)],
                "start": 0.0,
                "end": duration,
            }]
            print(f"[align_audiocpp] audio={duration}s <= {DIRECT_MAX_SEC:.0f}s | mode=DIRECT 1-shot (0 cuts, backend={args.backend})")
        else:
            # Case 2 / 3: Audio > 110s — MUST anchor sentence boundaries acoustically (NEVER blind ratio!)
            seed_segs = None
            if args.seed_words and Path(args.seed_words).exists():
                seed_segs = json.loads(Path(args.seed_words).read_text(encoding="utf-8-sig")).get("segments")

            if seed_segs and len(seed_segs) == len(lines):
                provenance_mode = "seed-anchored sentence-chunks + Qwen3-ForcedAligner-0.6B"
                anchor_ref = [
                    {"line_no": i, "text": ln, "start": float(s["start"]), "end": float(s["end"])}
                    for i, (ln, s) in enumerate(zip(lines, seed_segs), 1)
                ]
            elif (not args.no_asr) and asr_model_path.exists():
                provenance_mode = "native qwen3_asr+aligner anchor -> sentence-chunks Qwen3-ForcedAligner-0.6B"
                print(f"[align_audiocpp] audio={duration}s > {DIRECT_MAX_SEC:.0f}s | Pass 1: native qwen3_asr+aligner anchor (1-call)...")
                asr_words = run_native_asr_anchor(cli_path, asr_model_path, model_path, args.backend, audio_path, input_sr, tdir)
                anchor_ref = anchor_lines_from_asr_words(lines, asr_words, duration)
                print(f"  [ANCHOR] mapped {len(asr_words)} acoustic words -> {len(anchor_ref)} verbatim sentences")
            elif args.allow_ratio_fallback:
                provenance_mode = "ratio-fallback (WARNING: unanchored) + Qwen3-ForcedAligner-0.6B"
                weights = [max(1.0, len(re.findall(r'[\u4e00-\u9fff]', ln)) + len(re.findall(r'[A-Za-z0-9]+', ln)) * 1.8) for ln in lines]
                wt = sum(weights)
                acc = 0.0
                anchor_ref = []
                for i, (ln, w) in enumerate(zip(lines, weights), 1):
                    s0 = duration * (acc / wt)
                    acc += w
                    s1 = duration * (acc / wt)
                    anchor_ref.append({"line_no": i, "text": ln, "start": round(s0, 3), "end": round(s1, 3)})
            else:
                raise SystemExit(
                    f"[ERROR] 音频时长 {duration}s 超过 Qwen3-ForcedAligner 单次编码上限 (~115s)，"
                    f"且未找到 Qwen3-ASR 锚定模型 ({asr_model_path}) 或 --seed-words。\n"
                    f"为防止字数比例盲切导致 1–2.5s 字幕不同步，已拒绝盲切！请配置 AUDIOCPP_ASR_MODEL 或显式传 --seed-words。"
                )

            chunks = plan_sentence_chunks(anchor_ref, duration, max_chunk_sec=min(args.max_chunk_sec, DIRECT_MAX_SEC - 5.0))
            print(f"[align_audiocpp] Pass 2: {len(chunks)} clean sentence-boundary chunk(s) (max {args.max_chunk_sec:.0f}s, backend={args.backend})")

        for ci, ch in enumerate(chunks):
            c_wav = tdir / f"c{ci:02d}.wav"
            c_out = tdir / f"c{ci:02d}_align.json"
            dur_c = max(0.2, ch["end"] - ch["start"])
            subprocess.run([
                "ffmpeg", "-nostdin", "-y", "-ss", f"{ch['start']:.3f}", "-t", f"{dur_c:.3f}",
                "-i", str(audio_path), "-ar", str(ALIGN_SR), "-ac", "1", "-c:a", "pcm_s16le", str(c_wav)
            ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

            c_text = " ".join(item["text"] for item in ch["lines"])
            raw_toks = run_align_chunk(cli_path, model_path, args.backend, c_wav, c_text, c_out)
            w_list, s_list = map_chunk_words_to_lines(ch["lines"], raw_toks, ch["start"])
            all_words.extend(w_list)
            all_segments.extend(s_list)
            print(f"  [ALIGN] chunk {ci + 1}/{len(chunks)} [{ch['start']:.2f}->{ch['end']:.2f}s] ({len(ch['lines'])} lines): {len(w_list)} tokens")

    # Enforce strict monotonic order & duration ceiling
    prev_s = 0.0
    for w in all_words:
        w["start"] = max(prev_s, min(duration, w["start"]))
        w["end"] = max(w["start"], min(duration, w["end"]))
        prev_s = w["start"]

    # Built-in acoustic drift sanity check against native anchor
    max_drift = 0.0
    if anchor_ref and len(anchor_ref) == len(all_segments):
        drifts = []
        for a, s in zip(anchor_ref, all_segments):
            ds = abs(s["start"] - a["start"])
            max_drift = max(max_drift, ds)
            if ds > 0.50:
                drifts.append((s["id"], a["start"], s["start"], ds))
        if drifts:
            print(f"[WARN] 检测到 {len(drifts)} 句与声学锚点偏差 >0.50s（最大 {max_drift:.2f}s）:")
            for sid, at, st, ds in drifts[:5]:
                print(f"  {sid}: anchor={at:.2f}s vs aligned={st:.2f}s (delta={ds:.2f}s)")
        else:
            print(f"[OK] 声学漂移复核通过：全片 {len(all_segments)} 句最大偏差 {max_drift:.2f}s (<= 0.50s)")

    payload = {
        "duration": round(duration, 2),
        "provenance": f"script_final.md + audio.cpp ({provenance_mode}, chunks={len(chunks)}, max_drift={max_drift:.2f}s, {args.backend})",
        "words": all_words,
        "segments": all_segments,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[OK] wrote {out_path} ({len(all_words)} words, {len(all_segments)} segments, {duration}s)")


if __name__ == "__main__":
    main()
