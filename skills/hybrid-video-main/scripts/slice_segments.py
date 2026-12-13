#!/usr/bin/env python3
"""
slice_segments.py — 按 30fps 帧边界自动或手动切分长片母音与词级 words.json。

功能：
1. 读取 <project>/01_input/voice.wav 与 words.json（含可选 clip_inserts）；
2. 自动模式（--target-sec 35）：在自然句间停顿处切分，绝不切在 clip_quote / clip_inserts 内部；
3. 手动模式（--cuts "21.6,76.96,..."）：按指定秒点切分并吸附至最近帧边界（默认 30fps）；
4. 为每段生成 segments/seg_XX/audio/voice.wav（48kHz stereo PCM）与本地 0.00s 起的 words.json；
5. 输出 02_design/segments_manifest.json 及每段关键句本地时间戳清单，直接用于子 Agent 任务包。
"""

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path


def run(cmd):
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        sys.stderr.write(f"[ERROR] Command failed: {' '.join(cmd)}\n{res.stderr}\n")
        sys.exit(res.returncode)
    return res.stdout.strip()


def probe_duration(wav_path: Path) -> float:
    out = run([
        "ffprobe", "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        str(wav_path),
    ])
    return round(float(out), 3)


def snap_frame(sec: float, fps: int) -> float:
    return round(round(sec * fps) / fps, 4)


def is_inside_clip(t: float, clips: list, margin: float = 0.4) -> bool:
    for cl in clips:
        if (float(cl["start"]) - margin) < t < (float(cl["end"]) + margin):
            return True
    return False


def choose_auto_cuts(master_words: dict, total_dur: float, target_sec: float,
                     min_sec: float, max_sec: float, fps: int) -> list:
    if total_dur <= max_sec:
        return []

    segments = master_words.get("segments", [])
    clips = list(master_words.get("clip_inserts", []))
    for sg in segments:
        if sg.get("kind") == "clip_quote":
            clips.append({"start": sg["start"], "end": sg["end"]})

    # Collect candidate boundaries at gaps between consecutive segments
    candidates = []
    for i in range(len(segments) - 1):
        cur_end = float(segments[i]["end"])
        nxt_start = float(segments[i + 1]["start"])
        mid = 0.5 * (cur_end + nxt_start)
        gap = max(0.0, nxt_start - cur_end)
        if not is_inside_clip(mid, clips):
            candidates.append((mid, gap))

    if not candidates:
        # Fallback to word gaps
        words = master_words.get("words", [])
        for i in range(len(words) - 1):
            cur_end = float(words[i]["end"])
            nxt_start = float(words[i + 1]["start"])
            gap = nxt_start - cur_end
            mid = 0.5 * (cur_end + nxt_start)
            if gap >= 0.25 and not is_inside_clip(mid, clips):
                candidates.append((mid, gap))

    cuts = []
    cursor = 0.0
    while total_dur - cursor > max_sec:
        ideal = cursor + target_sec
        lo = cursor + min_sec
        hi = min(cursor + max_sec, total_dur - min_sec * 0.75)
        if hi <= lo:
            break

        in_window = [c for c in candidates if lo <= c[0] <= hi]
        if in_window:
            # Prefer larger pauses close to ideal duration
            best_t, _ = max(
                in_window,
                key=lambda c: c[1] * 10.0 - abs(c[0] - ideal) * 0.25,
            )
        else:
            best_t = ideal

        snapped = snap_frame(best_t, fps)
        if snapped <= cursor + 5.0 or total_dur - snapped < 8.0:
            break
        cuts.append(snapped)
        cursor = snapped

    return cuts


def main():
    parser = argparse.ArgumentParser(
        description="Slice master voice.wav and words.json into frame-snapped segments."
    )
    parser.add_argument("--project", required=True, help="Project root containing 01_input/")
    parser.add_argument("--cuts", default="", help="Optional comma-separated manual cut points in seconds")
    parser.add_argument("--target-sec", type=float, default=35.0, help="Auto-slice target duration per segment (default: 35s)")
    parser.add_argument("--min-sec", type=float, default=20.0, help="Auto-slice minimum segment duration (default: 20s)")
    parser.add_argument("--max-sec", type=float, default=55.0, help="Auto-slice maximum segment duration (default: 55s)")
    parser.add_argument("--fps", type=int, default=30, help="Frame rate for exact boundary snapping (default: 30)")
    parser.add_argument("--normalize-master", action="store_true",
                        help="Pre-normalize master audio to -14 LUFS before slicing for uniform cross-segment loudness")
    args = parser.parse_args()

    proj = Path(args.project).resolve()
    in_dir = proj / "01_input"
    master_wav = in_dir / "voice.wav"
    words_path = in_dir / "words.json"

    if not master_wav.exists():
        # Fallback to other common audio names if voice.wav is absent
        for alt in ("voice.mp3", "voice.m4a", "audio.wav"):
            if (in_dir / alt).exists():
                master_wav = in_dir / alt
                break
    if not master_wav.exists():
        sys.stderr.write(f"[ERROR] Master audio not found under {in_dir}\n")
        sys.exit(1)
    if not words_path.exists():
        sys.stderr.write(f"[ERROR] words.json not found at {words_path}\n")
        sys.exit(1)

    master_words = json.loads(words_path.read_text(encoding="utf-8"))
    total_dur = probe_duration(master_wav)

    clips_all = list(master_words.get("clip_inserts", []))
    for sg in master_words.get("segments", []):
        if sg.get("kind") == "clip_quote":
            clips_all.append({"start": sg["start"], "end": sg["end"]})

    if args.cuts.strip():
        raw_cuts = sorted(float(x.strip()) for x in args.cuts.split(",") if x.strip())
        cuts = []
        for c in raw_cuts:
            if 0.5 < c < total_dur - 0.5:
                sc = snap_frame(c, args.fps)
                if is_inside_clip(sc, clips_all, margin=0.05):
                    print(f"[WARN] Manual cut {sc:.3f}s falls inside a clip_quote/clip_insert range!", file=sys.stderr)
                cuts.append(sc)
    else:
        cuts = choose_auto_cuts(master_words, total_dur, args.target_sec, args.min_sec, args.max_sec, args.fps)

    boundaries = [0.0] + cuts + [total_dur]
    seg_plan = []
    for idx in range(len(boundaries) - 1):
        seg_plan.append((f"seg_{idx + 1:02d}", boundaries[idx], boundaries[idx + 1]))

    tmp_dir_ctx = tempfile.TemporaryDirectory() if args.normalize_master else None
    src_audio = master_wav
    try:
        if args.normalize_master:
            norm_wav = Path(tmp_dir_ctx.name) / "master_norm.wav"
            run([
                "ffmpeg", "-y", "-v", "error", "-i", str(master_wav),
                "-af", "loudnorm=I=-14.0:TP=-1.5:LRA=11",
                "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
                str(norm_wav),
            ])
            src_audio = norm_wav

        manifest = []
        for idx, (name, raw_s, raw_e) in enumerate(seg_plan):
            is_last = idx == len(seg_plan) - 1
            s = snap_frame(raw_s, args.fps)
            e = total_dur if is_last else snap_frame(raw_e, args.fps)
            dur = round(e - s, 4)

            seg_dir = proj / "segments" / name
            aud_dir = seg_dir / "audio"
            aud_dir.mkdir(parents=True, exist_ok=True)
            out_wav = aud_dir / "voice.wav"

            cmd = [
                "ffmpeg", "-y", "-v", "error",
                "-ss", f"{s:.4f}",
            ]
            if not is_last:
                cmd += ["-t", f"{dur:.4f}"]
            cmd += [
                "-i", str(src_audio),
                "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
                str(out_wav),
            ]
            run(cmd)
            actual_dur = probe_duration(out_wav)

            # Midpoint ownership guarantees every word/segment belongs to exactly one seg_XX
            upper_bound = (e + 0.1) if is_last else e
            local_words = []
            for w in master_words.get("words", []):
                mid = 0.5 * (float(w["start"]) + float(w["end"]))
                if (mid >= s or (idx == 0 and mid >= 0.0)) and mid < upper_bound:
                    ws = max(0.0, round(float(w["start"]) - s, 3))
                    we = min(actual_dur, round(float(w["end"]) - s, 3))
                    if we >= ws:
                        local_words.append({"word": w["word"], "start": ws, "end": we})

            local_segs = []
            anchors = []
            for sg in master_words.get("segments", []):
                mid = 0.5 * (float(sg["start"]) + float(sg["end"]))
                if (mid >= s or (idx == 0 and mid >= 0.0)) and mid < upper_bound:
                    rec = dict(sg)
                    rec["start"] = max(0.0, round(float(sg["start"]) - s, 3))
                    rec["end"] = min(actual_dur, round(float(sg["end"]) - s, 3))
                    local_segs.append(rec)
                    tag = " [CLIP_QUOTE]" if rec.get("kind") == "clip_quote" else ""
                    anchors.append({
                        "t": rec["start"],
                        "end": rec["end"],
                        "text": rec.get("text", ""),
                        "kind": rec.get("kind", "narration"),
                    })

            local_clips = []
            for cl in master_words.get("clip_inserts", []):
                mid = 0.5 * (float(cl["start"]) + float(cl["end"]))
                if mid >= s and mid < upper_bound:
                    c2 = dict(cl)
                    c2["start"] = max(0.0, round(float(cl["start"]) - s, 3))
                    c2["end"] = min(actual_dur, round(float(cl["end"]) - s, 3))
                    local_clips.append(c2)

            seg_words_obj = {
                "segment": name,
                "global_start": s,
                "global_end": e,
                "duration": actual_dur,
                "provenance": master_words.get("provenance", "slice_segments.py"),
                "clip_inserts": local_clips,
                "words": local_words,
                "segments": local_segs,
            }
            (seg_dir / "words.json").write_text(
                json.dumps(seg_words_obj, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )

            manifest.append({
                "name": name,
                "start": s,
                "end": e,
                "duration": actual_dur,
                "segments": len(local_segs),
                "words": len(local_words),
                "clip_inserts": len(local_clips),
                "anchors": anchors,
            })

            clip_note = f", {len(local_clips)} clip_inserts" if local_clips else ""
            print(f"[OK] {name}: {s:6.2f}s -> {e:6.2f}s (dur={actual_dur:5.3f}s, {len(local_segs)} segs, {len(local_words)} words{clip_note})")
            for a in anchors:
                badge = " [CLIP]" if a["kind"] == "clip_quote" else ""
                print(f"     @{a['t']:5.2f}s{badge} {a['text']}")

        design_dir = proj / "02_design"
        design_dir.mkdir(parents=True, exist_ok=True)
        manifest_path = design_dir / "segments_manifest.json"
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\n[DONE] Wrote {len(manifest)} segments -> {manifest_path}")
    finally:
        if tmp_dir_ctx is not None:
            tmp_dir_ctx.cleanup()


if __name__ == "__main__":
    main()
