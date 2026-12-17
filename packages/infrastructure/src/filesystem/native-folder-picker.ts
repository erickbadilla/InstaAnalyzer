import type { Subprocess } from "bun";

/**
 * Native "choose folder" dialog (design D8 save flow, spec `story-viewing`).
 *
 * The dashboard runs in the user's DEFAULT browser, which may not expose a
 * web-native folder picker (the File System Access API is Chromium-only and
 * reveals no absolute path). So the SERVER opens the platform's native dialog
 * and returns the chosen path — this works in every browser and records the
 * `savedPath`. The HTTP request blocks while the dialog is open (the user is
 * looking at it).
 */
export interface FolderPickerPort {
  /**
   * Opens the platform's native "choose folder" dialog. Resolves with the
   * chosen absolute folder path, or `null` when the user cancels. Throws when
   * no dialog tool is available or it fails — the caller then falls back to a
   * typed path so the user is never dead-ended.
   */
  pickFolder(prompt: string): Promise<string | null>;
}

/** The dialog tool could not be launched (not installed / not executable). */
class DialogToolMissingError extends Error {}

interface ToolOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

/**
 * Runs a dialog tool to completion, capturing its output. Throws
 * {@link DialogToolMissingError} when the tool itself cannot be launched (as
 * opposed to running and reporting a failure).
 */
async function runTool(cmd: string, args: readonly string[]): Promise<ToolOutput> {
  let child: Subprocess<"ignore", "pipe", "pipe">;
  try {
    child = Bun.spawn([cmd, ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    throw new DialogToolMissingError(
      `"${cmd}" could not be launched (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode };
}

/**
 * The real folder picker: spawns the platform's native dialog tool. macOS uses
 * AppleScript (`osascript`), Windows PowerShell's `FolderBrowserDialog`, Linux
 * `zenity` (GNOME) with a `kdialog` (KDE) fallback.
 */
export class NativeFolderPicker implements FolderPickerPort {
  async pickFolder(prompt: string): Promise<string | null> {
    switch (process.platform) {
      case "darwin":
        return this.pickOnMacos(prompt);
      case "win32":
        return this.pickOnWindows(prompt);
      case "linux":
        return this.pickOnLinux(prompt);
      default:
        throw new Error(
          `No native folder dialog is available on platform "${process.platform}"`,
        );
    }
  }

  private async pickOnMacos(prompt: string): Promise<string | null> {
    // `choose folder` prints the POSIX path (trailing slash) on success; the
    // user cancelling makes osascript exit non-zero with AppleScript error
    // -128 ("User canceled").
    const script = `POSIX path of (choose folder with prompt ${JSON.stringify(prompt)})`;
    const { stdout, stderr, exitCode } = await runTool("osascript", ["-e", script]);
    if (exitCode === 0) {
      const path = stdout.trim();
      return path.length > 0 ? path : null;
    }
    if (/-128|user canceled/i.test(stderr)) return null;
    throw new Error(stderr.trim() || `osascript exited with code ${exitCode}`);
  }

  private async pickOnWindows(prompt: string): Promise<string | null> {
    const script =
      "Add-Type -AssemblyName System.Windows.Forms; " +
      "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog; " +
      `$dlg.Description = ${JSON.stringify(prompt)}; ` +
      "$dlg.ShowNewFolderButton = $true; " +
      "if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }";
    const { stdout, stderr, exitCode } = await runTool("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      script,
    ]);
    if (exitCode !== 0) {
      throw new Error(stderr.trim() || `powershell exited with code ${exitCode}`);
    }
    // Cancel → the dialog prints nothing.
    const path = stdout.trim();
    return path.length > 0 ? path : null;
  }

  private async pickOnLinux(prompt: string): Promise<string | null> {
    // zenity (GNOME) first, then kdialog (KDE). A MISSING tool falls through to
    // the next; a tool that runs and fails is a real error. Neither installed →
    // throw (the caller falls back to a typed path).
    try {
      return await this.pickWithZenity(prompt);
    } catch (error) {
      if (!(error instanceof DialogToolMissingError)) throw error;
    }
    try {
      return await this.pickWithKdialog(prompt);
    } catch (error) {
      if (!(error instanceof DialogToolMissingError)) throw error;
    }
    throw new Error("No native folder dialog tool found (install zenity or kdialog)");
  }

  private async pickWithZenity(prompt: string): Promise<string | null> {
    const { stdout, stderr, exitCode } = await runTool("zenity", [
      "--file-selection",
      "--directory",
      `--title=${prompt}`,
    ]);
    if (exitCode === 0) {
      const path = stdout.trim();
      return path.length > 0 ? path : null;
    }
    // zenity: 1 = Cancel, 5 = Escape pressed.
    if (exitCode === 1 || exitCode === 5) return null;
    throw new Error(stderr.trim() || `zenity exited with code ${exitCode}`);
  }

  private async pickWithKdialog(prompt: string): Promise<string | null> {
    const { stdout, stderr, exitCode } = await runTool("kdialog", [
      "--getexistingdirectory",
      "",
      "--title",
      prompt,
    ]);
    if (exitCode === 0) {
      const path = stdout.trim();
      return path.length > 0 ? path : null;
    }
    if (exitCode === 1) return null; // Cancel.
    throw new Error(stderr.trim() || `kdialog exited with code ${exitCode}`);
  }
}