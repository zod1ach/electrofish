/*
 * electron-builder afterPack hook. On macOS it gives the packed app an ad-hoc
 * signature, so that its signature covers the files packed into it. Without
 * one, macOS on Apple silicon reports a downloaded copy as damaged. An ad-hoc
 * signature names no developer: the user still has to allow the app once.
 */
const { execFileSync } = require("node:child_process");
const path = require("node:path");

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
};
