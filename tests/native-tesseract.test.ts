import { describe, expect, it } from "vitest";
import {
  NativeTesseractEngine,
  parseTesseractTsv,
  type NativeTesseractRunInput,
} from "../src/ocr/native-tesseract.js";

const SAMPLE_TSV = [
  "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
  "1\t1\t0\t0\t0\t0\t0\t0\t600\t1000\t-1\t",
  "4\t1\t1\t1\t1\t0\t40\t60\t120\t28\t-1\t",
  "5\t1\t1\t1\t1\t1\t40\t60\t120\t28\t96.5\tKBZPay",
  "5\t1\t1\t1\t2\t1\t40\t110\t90\t24\t92.0\tAmount:",
  "5\t1\t1\t1\t2\t2\t140\t110\t110\t24\t88.0\t50,000",
  "5\t1\t1\t1\t2\t3\t260\t110\t30\t24\t95.0\tKs",
].join("\n");

describe("NativeTesseractEngine", () => {
  it("builds CLI arguments with langs, psm, oem, tessdataDir, and extraArgs", () => {
    const engine = new NativeTesseractEngine({
      binaryPath: "/usr/local/bin/tesseract",
      psm: 6,
      oem: 1,
      tessdataDir: "/opt/tessdata",
      extraArgs: ["-c", "preserve_interword_spaces=1"],
    });

    expect(engine.buildArgs(["eng", "mya", "tha"])).toEqual([
      "stdin",
      "stdout",
      "-l",
      "eng+mya+tha",
      "--psm",
      "6",
      "--oem",
      "1",
      "--tessdata-dir",
      "/opt/tessdata",
      "-c",
      "preserve_interword_spaces=1",
      "tsv",
    ]);
  });

  it("parses Tesseract TSV output into lines, words, bounding boxes, and normalized confidence", () => {
    const parsed = parseTesseractTsv(SAMPLE_TSV);

    expect(parsed.text).toBe("KBZPay\nAmount: 50,000 Ks");
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[0]?.text).toBe("KBZPay");
    expect(parsed.lines[1]?.text).toBe("Amount: 50,000 Ks");
    expect(parsed.lines[1]?.bbox).toEqual({ x0: 40, y0: 110, x1: 290, y1: 134 });
    expect(parsed.words).toHaveLength(4);
    expect(parsed.words[0]?.confidence).toBe(0.965);
    expect(parsed.confidence).toBeCloseTo(0.9288, 3);
  });

  it("executes via runner and returns OcrResult", async () => {
    const captured: NativeTesseractRunInput[] = [];
    const engine = new NativeTesseractEngine({
      binaryPath: "tesseract",
      psm: 6,
      timeoutMs: 12_000,
      runner: async (input) => {
        captured.push(input);
        return { stdout: SAMPLE_TSV, stderr: "", exitCode: 0 };
      },
    });

    const dummyBuf = Buffer.from("fake-png-bytes");
    const result = await engine.recognize(dummyBuf, ["eng", "mya"]);

    expect(captured).toHaveLength(1);
    expect(captured[0]?.binaryPath).toBe("tesseract");
    expect(captured[0]?.args).toEqual(["stdin", "stdout", "-l", "eng+mya", "--psm", "6", "tsv"]);
    expect(captured[0]?.timeoutMs).toBe(12_000);
    expect(captured[0]?.stdin.equals(dummyBuf)).toBe(true);

    expect(result.engine).toBe("native-tesseract");
    expect(result.languages).toEqual(["eng", "mya"]);
    expect(result.text).toBe("KBZPay\nAmount: 50,000 Ks");
    expect(result.confidence).toBeGreaterThan(0.9);
  });

  it("throws a helpful error on non-zero exit code", async () => {
    const engine = new NativeTesseractEngine({
      runner: async () => ({
        stdout: "",
        stderr: "Error opening data file /usr/share/tessdata/mya.traineddata",
        exitCode: 1,
      }),
    });

    await expect(engine.recognize(Buffer.from("x"), ["eng", "mya"])).rejects.toThrow(
      /Native Tesseract failed.*mya\.traineddata/i,
    );
  });

  it("throws an actionable missing-binary error when binaryPath does not exist", async () => {
    const engine = new NativeTesseractEngine({
      binaryPath: "nonexistent-tesseract-binary-xyz-999",
    });

    await expect(engine.recognize(Buffer.from("x"), ["eng"])).rejects.toThrow(
      /was not found on PATH/i,
    );
  });
});
