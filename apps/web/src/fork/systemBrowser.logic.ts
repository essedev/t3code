import { mediaFileReference } from "@t3tools/client-runtime/media-reference";
import type { AssetResource } from "@t3tools/contracts/assets";

/**
 * The signed asset a remote environment's file opens through. A workspace-relative path lets an
 * HTML page load the files of its own folder, as in the integrated browser; any other path signs
 * the file alone.
 */
export function systemBrowserAssetResource(
  absolutePath: string,
  workspaceRoot: string | undefined,
): AssetResource {
  const relativePath = mediaFileReference(absolutePath, workspaceRoot).relativePath;
  const separator = Math.max(absolutePath.lastIndexOf("/"), absolutePath.lastIndexOf("\\"));
  return {
    _tag: "draft-workspace-file",
    cwd: workspaceRoot ?? (absolutePath.slice(0, separator) || absolutePath),
    path: relativePath ?? absolutePath,
  };
}
