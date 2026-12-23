/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Subprocess } from "resource://gre/modules/Subprocess.sys.mjs";

/**
 * @param {string[]} args - Claude Platform CLI auth subcommand and flags.
 * @param {AbortSignal} signal - Cancels the process.
 * @returns {Promise<string>} Command output.
 */
async function runAuth(args, signal) {
  const command = Services.env.get("MOZ_SMARTWINDOW_ANT_CLI");
  if (!command || !PathUtils.isAbsolute(command)) {
    throw new Error("Claude Platform CLI not configured");
  }
  signal.throwIfAborted();
  const process = await Subprocess.call({
    command,
    arguments: ["auth", ...args, "--profile", "firefox-smart-window"],
  });
  const abort = () => process.kill();
  if (signal.aborted) {
    abort();
  }
  signal.addEventListener("abort", abort);
  try {
    let output = "";
    let chunk;
    while ((chunk = await process.stdout.readString())) {
      output += chunk;
    }
    const { exitCode } = await process.wait();
    if (exitCode !== 0) {
      throw new Error("Claude Platform sign-in failed");
    }
    return output.trim();
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/**
 * @param {AbortSignal} signal - Cancels browser sign-in.
 * @returns {Promise<object>} A dedicated CLI profile manages refresh and revocation.
 */
export async function signInWithClaude(signal) {
  await runAuth(["login"], signal);
  return {
    accessToken: requestSignal =>
      runAuth(["print-credentials", "--access-token"], requestSignal),
    revoke: revokeSignal => runAuth(["logout"], revokeSignal),
  };
}
