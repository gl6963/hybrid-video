#!/usr/bin/env python3
"""
produce_vo.py — Step 6 单命令闭环：gemini-tts 合成（支持 --clip-spec 原声视频切片嵌轨）→ 本地 CUDA 强对齐 → 下游交接包校验。
支持 --skip-tts 直接复用真人录音或已合成的 01_input/voice.wav。

用法:
  # 常规纯旁白
  python produce_vo.py --project <project_dir> [--voice 2] [--style "..."] [--skip-tts]

  # 嵌入 1~N 段真实原声视频切片（自动按引出句分段合成 TTS、统一 -14 LUFS 响度嵌轨、分段零漂移 CUDA 强对齐并合并 words.json + clip_inserts.json）
  python produce_vo.py --project <project_dir> --voice 2 --clip-spec <00_prep/clip_spec.json>

clip_spec.json 示例:
[
  {
    "id": "sacks_quote",
    "split_after": "听听他的原话。",
    "file": "evidence/sacks_quote.mp4",
    "source_label": "Bloomberg Tech · David Sacks",
    "gap_sec": 0.35,
    "subtitles": [
      {"rel_start": 0.15, "rel_end": 1.67, "text": "在我看来，这还是借口。", "text_en": "Again, this feels like an excuse to me."}
    ]
  }
]
"""

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

SKILL_SCRIPTS = Path(__file__).resolve().parent
DEFAULT_TTS_SCRIPT = Path(
    os.environ.get(
        "GEMINI_TTS_SCRIPT",
        str(Path.home() / ".gemini" / "config" / "skills" / "gemini-tts" / "scripts" / "gemini_tts.py"),
    )
).expanduser()


def run_step(label: str, cmd: list[str]):
    print(f"\n=== [{label}] ===", flush=True)
    print("  $", " ".join(cmd), flush=True)
    res = subprocess.run(cmd)
    if res.returncode != 0:
        raise SystemExit(f"[FAIL] {label} exited with code {res.returncode}")


def probe_duration(p: Path) -> float:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", str(p)],
        capture_output=True, text=True, check=True
    )
    return float(r.stdout.strip())


def norm_audio_48k(src: Path, dst: Path, lufs: float = -14.0):
    subprocess.run([
        "ffmpeg", "-nostdin", "-y", "-v", "error", "-i", str(src), "-vn",
        "-af", f"loudnorm=I={lufs}:TP=-1.5:LRA=9",
        "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(dst)
    ], check=True)


def make_silence_48k(dst: Path, sec: float):
    subprocess.run([
        "ffmpeg", "-nostdin", "-y", "-v", "error",
        "-f", "lavfi", "-i", f"anullsrc=r=48000:cl=stereo:d={sec}",
        "-c:a", "pcm_s16le", str(dst)
    ], check=True)


def run_with_clip_inserts(args, input_dir: Path, script_p: Path, audio_p: Path, words_p: Path):
    spec_p = Path(args.clip_spec).resolve()
    if not spec_p.exists():
        raise SystemExit(f"[ERROR] 找不到 clip-spec 文件: {spec_p}")
    specs = json.loads(spec_p.read_text(encoding="utf-8-sig"))
    if not isinstance(specs, list) or not specs:
        raise SystemExit("[ERROR] clip-spec 必须为非空 JSON 数组")

    tts_p = Path(args.tts_script)
    if not tts_p.exists():
        raise SystemExit(f"[ERROR] 未找到本机 gemini_tts.py: {tts_p}")

    full_text = script_p.read_text(encoding="utf-8-sig").strip()
    # 按 split_after 顺序将全文拆分为 N+1 段旁白
    parts_text: list[str] = []
    cursor = 0
    for sp in specs:
        marker = sp.get("split_after", "").strip()
        if not marker:
            raise SystemExit(f"[ERROR] clip-spec 项缺少 split_after: {sp}")
        pos = full_text.find(marker, cursor)
        if pos < 0:
            raise SystemExit(f"[ERROR] 在 {script_p.name} 中未按顺序找到引出句: {marker!r}")
        cut = pos + len(marker)
        parts_text.append(full_text[cursor:cut].strip())
        cursor = cut
    parts_text.append(full_text[cursor:].strip())

    with tempfile.TemporaryDirectory() as td:
        tdir = Path(td)
        concat_files: list[Path] = []
        part_records: list[dict] = []
        clip_inserts_meta: list[dict] = []
        timeline_pos = 0.0

        for idx, ptext in enumerate(parts_text):
            if ptext:
                pmd = tdir / f"part_{idx:02d}.md"
                praw = tdir / f"part_{idx:02d}_raw.wav"
                pnorm = tdir / f"part_{idx:02d}_norm.wav"
                pwords = tdir / f"part_{idx:02d}_words.json"
                pmd.write_text(ptext + "\n", encoding="utf-8")
                run_step(f"TTS 分段 {idx + 1}/{len(parts_text)}", [
                    sys.executable, "-u", str(tts_p), "speak",
                    "--file", str(pmd),
                    "--voice", str(args.voice),
                    "--style", args.style,
                    "--max-chars", "420",
                    "--output", str(praw),
                ])
                norm_audio_48k(praw, pnorm, lufs=-14.0)
                align_cmd = [
                    sys.executable, str(SKILL_SCRIPTS / "align_audiocpp.py"),
                    "--audio", str(pnorm),
                    "--script", str(pmd),
                    "--out", str(pwords),
                    "--backend", args.backend,
                ]
                if args.no_asr:
                    align_cmd.append("--no-asr")
                run_step(f"CUDA 强对齐分段 {idx + 1}/{len(parts_text)}", align_cmd)

                pdur = probe_duration(pnorm)
                concat_files.append(pnorm)
                part_records.append({
                    "kind": "narration",
                    "offset": timeline_pos,
                    "duration": pdur,
                    "words_json": json.loads(pwords.read_text(encoding="utf-8")),
                })
                timeline_pos += pdur

            # 紧接对应原声视频切片（前/后气口缓冲 + 响度统一原声）
            if idx < len(specs):
                sp = specs[idx]
                clip_rel = sp["file"]
                clip_abs = (input_dir / clip_rel).resolve()
                if not clip_abs.exists():
                    raise SystemExit(f"[ERROR] 找不到原声实证切片: {clip_abs}")
                gap = float(sp.get("gap_sec", 0.35))
                if gap > 0:
                    g1 = tdir / f"gap_{idx:02d}_pre.wav"
                    make_silence_48k(g1, gap)
                    concat_files.append(g1)
                    timeline_pos += probe_duration(g1)

                cnorm = tdir / f"clip_{idx:02d}_norm.wav"
                norm_audio_48k(clip_abs, cnorm, lufs=-14.0)
                cdur = probe_duration(cnorm)
                cstart = round(timeline_pos, 3)
                cend = round(cstart + cdur, 3)
                concat_files.append(cnorm)
                timeline_pos += cdur

                part_records.append({
                    "kind": "clip_quote",
                    "spec": sp,
                    "start": cstart,
                    "end": cend,
                    "duration": cdur,
                })

                if gap > 0 and idx + 1 < len(parts_text) and parts_text[idx + 1]:
                    g2 = tdir / f"gap_{idx:02d}_post.wav"
                    make_silence_48k(g2, gap)
                    concat_files.append(g2)
                    timeline_pos += probe_duration(g2)

        # 无损拼接总时钟 01_input/voice.wav
        clist = tdir / "concat.txt"
        clist.write_text(
            "\n".join(f"file '{p.as_posix()}'" for p in concat_files) + "\n",
            encoding="utf-8"
        )
        audio_p.parent.mkdir(parents=True, exist_ok=True)
        run_step("拼接总时钟 voice.wav（含原声实证切片）", [
            "ffmpeg", "-nostdin", "-y", "-v", "error",
            "-f", "concat", "-safe", "0", "-i", str(clist),
            "-c:a", "pcm_s16le", str(audio_p)
        ])
        total_dur = probe_duration(audio_p)

        # 合并 words.json + clip_inserts.json
        merged_words = []
        merged_segments = []
        seg_no = 0
        for rec in part_records:
            if rec["kind"] == "narration":
                off = rec["offset"]
                wj = rec["words_json"]
                for w in wj.get("words", []):
                    merged_words.append({
                        "word": w["word"],
                        "start": round(float(w["start"]) + off, 2),
                        "end": round(float(w["end"]) + off, 2),
                    })
                for sg in wj.get("segments", []):
                    seg_no += 1
                    merged_segments.append({
                        "id": f"s{seg_no:02d}",
                        "kind": "narration",
                        "text": sg["text"],
                        "start": round(float(sg["start"]) + off, 2),
                        "end": round(float(sg["end"]) + off, 2),
                    })
            else:
                sp = rec["spec"]
                cstart, cend, cdur = rec["start"], rec["end"], rec["duration"]
                clip_subs_out = []
                for sub in sp.get("subtitles", []):
                    seg_no += 1
                    s_rec = {
                        "id": f"c{seg_no:02d}",
                        "kind": "clip_quote",
                        "speaker": sp.get("source_label", sp.get("id", "clip")),
                        "text": sub["text"],
                        "text_en": sub.get("text_en", ""),
                        "start": round(cstart + float(sub["rel_start"]), 2),
                        "end": round(min(cstart + float(sub["rel_end"]), cend), 2),
                    }
                    merged_segments.append(s_rec)
                    clip_subs_out.append(s_rec)
                clip_inserts_meta.append({
                    "id": sp["id"],
                    "file": sp["file"],
                    "source_label": sp.get("source_label", sp["id"]),
                    "start": round(cstart, 2),
                    "end": round(cend, 2),
                    "duration": round(cdur, 2),
                    "subtitles": clip_subs_out,
                })

        words_payload = {
            "duration": round(total_dur, 2),
            "provenance": f"script_final.md + gemini-tts(voice={args.voice}) + {len(clip_inserts_meta)} original clip(s) + audio.cpp Qwen3-ForcedAligner (segmented 0-drift CUDA)",
            "clip_inserts": clip_inserts_meta,
            "words": merged_words,
            "segments": merged_segments,
        }
        words_p.write_text(json.dumps(words_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        (input_dir / "clip_inserts.json").write_text(
            json.dumps(clip_inserts_meta, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        print(f"[OK] 嵌轨完成: total={total_dur:.2f}s | {len(merged_words)} words | {len(clip_inserts_meta)} clip insert(s)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", required=True, help="项目根目录（包含 01_input/script_final.md）")
    ap.add_argument("--script", default=None, help="自定义文稿路径（默认 <project>/01_input/script_final.md）")
    ap.add_argument("--audio", default=None, help="自定义音频路径（默认 <project>/01_input/voice.wav）")
    ap.add_argument("--words-out", default=None, help="自定义词级时间轴输出（默认 <project>/01_input/words.json）")
    ap.add_argument("--clip-spec", default=None, help="可选：原声视频切片嵌轨配置 JSON（启用分段 TTS + 自动响度嵌轨 + 零漂移合并对齐）")
    ap.add_argument("--voice", default="1", help="gemini-tts 音色编号（1=My Persona, 2=Daro/Charon, 3=Charon年轻版）")
    ap.add_argument("--style", default="平直干脆、吐字清晰、节奏紧凑、自然新闻评论口吻", help="gemini-tts 朗读风格指令")
    ap.add_argument("--tts-script", default=str(DEFAULT_TTS_SCRIPT))
    ap.add_argument("--backend", default="cuda", help="audio.cpp 推理后端（默认 cuda）")
    ap.add_argument("--skip-tts", action="store_true", help="跳过 TTS 合成，直接使用已有的 voice.wav（真人录音或重对齐）")
    ap.add_argument("--skip-lint", action="store_true", help="跳过 script_final.md 严格体检")
    ap.add_argument("--no-asr", action="store_true", help="关闭离线 Qwen3-ASR 切块锚定")
    args = ap.parse_args()

    proj = Path(args.project).resolve()
    input_dir = proj / "01_input"
    script_p = Path(args.script).resolve() if args.script else input_dir / "script_final.md"
    audio_p = Path(args.audio).resolve() if args.audio else input_dir / "voice.wav"
    words_p = Path(args.words_out).resolve() if args.words_out else input_dir / "words.json"

    if not script_p.exists():
        raise SystemExit(f"[ERROR] 找不到定稿文稿: {script_p}")

    if not args.skip_lint:
        run_step("1/4 文稿严格体检 (lint_script.mjs --strict)", [
            "node", str(SKILL_SCRIPTS / "lint_script.mjs"),
            "--input", str(script_p), "--strict"
        ])

    if args.clip_spec:
        run_with_clip_inserts(args, input_dir, script_p, audio_p, words_p)
    else:
        if not args.skip_tts:
            tts_p = Path(args.tts_script)
            if not tts_p.exists():
                raise SystemExit(f"[ERROR] 未找到本机 gemini_tts.py: {tts_p}")
            audio_p.parent.mkdir(parents=True, exist_ok=True)
            run_step("2/4 本机 gemini-tts 合成配音", [
                sys.executable, "-u", str(tts_p), "speak",
                "--file", str(script_p),
                "--voice", str(args.voice),
                "--style", args.style,
                "--max-chars", "420",
                "--output", str(audio_p),
            ])
        else:
            if not audio_p.exists():
                raise SystemExit(f"[ERROR] 已开启 --skip-tts，但未找到音频文件: {audio_p}")
            print(f"\n=== [2/4 跳过 TTS，复用已有音频] ===\n  {audio_p}")

        align_cmd = [
            sys.executable, str(SKILL_SCRIPTS / "align_audiocpp.py"),
            "--audio", str(audio_p),
            "--script", str(script_p),
            "--out", str(words_p),
            "--backend", args.backend,
        ]
        if args.no_asr:
            align_cmd.append("--no-asr")
        run_step("3/4 本地 CUDA 声学强对齐 (align_audiocpp.py)", align_cmd)

    verify_dir = words_p.parent if words_p.name == "words.json" else input_dir
    run_step("4/4 下游交接包门禁校验 (verify_handoff.mjs)", [
        "node", str(SKILL_SCRIPTS / "verify_handoff.mjs"),
        "--dir", str(verify_dir),
    ])

    print(f"\n[DONE] 黄金链路全部通过！可直接将 {input_dir} 移交 hybrid-code-video(-lite)。")


if __name__ == "__main__":
    main()
