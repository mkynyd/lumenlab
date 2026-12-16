/**
 * P5 LibreOffice bridge: legacy Office parsing and Office → PDF export share
 * one bounded conversion entry. LibreOffice is deliberately NOT part of the
 * generic LaTeX/Python build environment.
 */
import { access, mkdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { classifyBuildFailure, type BuildFailure } from "./errors";
import { runProcess } from "./process";

export function resolveSofficePath(environment: NodeJS.ProcessEnv = process.env): string {
  if (environment.ARTIFACT_SOFFICE_PATH) return environment.ARTIFACT_SOFFICE_PATH;
  if (process.platform === "darwin") return "/Applications/LibreOffice.app/Contents/MacOS/soffice";
  return "soffice";
}

export interface OfficeConversionInput {
  inputPath: string;
  /** LibreOffice filter target, e.g. pdf, pptx, docx, xlsx, fodp. */
  target: string;
  outputDir: string;
  timeoutMs?: number;
  sofficePath?: string;
  signal?: AbortSignal;
  isolate?: boolean;
}

export interface OfficeConversionResult {
  ok: boolean;
  outputPath: string | null;
  durationMs: number;
  log: string;
  failure: BuildFailure | null;
}

export async function convertWithLibreOffice(
  input: OfficeConversionInput
): Promise<OfficeConversionResult> {
  const soffice = input.sofficePath ?? resolveSofficePath();
  const available = await exists(soffice);
  if (!available && soffice !== "soffice") {
    return {
      ok: false,
      outputPath: null,
      durationMs: 0,
      log: "",
      failure: {
        category: "missing_executable",
        message: `找不到 LibreOffice：${soffice}`,
        hint: "设置 ARTIFACT_SOFFICE_PATH 或在镜像中安装 LibreOffice",
      },
    };
  }

  const timeoutMs = input.timeoutMs ?? Number(process.env.ARTIFACT_BUILD_TIMEOUT_MS ?? 600_000);
  await mkdir(join(/* turbopackIgnore: true */ input.outputDir, ".tmp"), { recursive: true });
  const profile = `file://${join(/* turbopackIgnore: true */ input.outputDir, ".lo-profile")}`;
  const result = await runProcess({
    command: soffice,
    args: [
      "--headless",
      "--norestore",
      "--nolockcheck",
      `-env:UserInstallation=${profile}`,
      "--convert-to",
      input.target,
      "--outdir",
      input.outputDir,
      input.inputPath,
    ],
    cwd: input.outputDir,
    timeoutMs,
    signal: input.signal,
    isolate: input.isolate,
  });

  const expected = join(
    /* turbopackIgnore: true */ input.outputDir,
    `${basename(input.inputPath, extname(input.inputPath))}.${targetExtension(input.target)}`
  );
  const output = await exists(expected);
  if (result.code !== 0 || !output || (await stat(/* turbopackIgnore: true */ expected)).size === 0) {
    return {
      ok: false,
      outputPath: null,
      durationMs: result.durationMs,
      log: result.combined,
      failure: classifyBuildFailure({
        timedOut: result.timedOut,
        code: result.code,
        output: result.combined,
      }),
    };
  }
  return {
    ok: true,
    outputPath: expected,
    durationMs: result.durationMs,
    log: result.combined,
    failure: null,
  };
}

function targetExtension(target: string): string {
  if (target === "fodp" || target === "fodt" || target === "fods" || target === "fodg") return target;
  return target.split(":").pop() ?? target;
}

function extname(path: string): string {
  const index = path.lastIndexOf(".");
  return index === -1 ? "" : path.slice(index);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(/* turbopackIgnore: true */ path);
    return true;
  } catch {
    return false;
  }
}
