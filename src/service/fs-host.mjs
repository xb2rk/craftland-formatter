/**
 * @fileoverview Real-filesystem ResolveHost for the service layer.
 *
 * Composes shared discovery primitives with Assets-root resolution.
 * Keeps the host construction in one place so callers do not duplicate
 * the Craftland project-layout rules.
 */

import * as path from "node:path";
import { findAssetsRoot } from "../resolve/imports.mjs";
import {
  collectStdlibDirs,
  editorGenDirForProject,
  exists,
  isDirectory,
  readCorePath,
} from "./discovery.mjs";

/**
 * Build a filesystem-backed resolve host for a workspace anchor path.
 * @param {string} anchorPath Any file or directory inside the workspace.
 * @returns {import("../resolve/imports.mjs").ResolveHost}
 */
export function createFsHost(anchorPath) {
  const assetsRoot = anchorPath ? findAssetsRoot(anchorPath, isDirectory) : null;
  const projectRoot = assetsRoot ? path.dirname(assetsRoot) : null;
  return {
    exists,
    isDirectory,
    assetsRoot,
    editorGenDir: projectRoot ? editorGenDirForProject(projectRoot) : null,
    corePath: projectRoot ? readCorePath(projectRoot) : null,
    stdlibDirs: collectStdlibDirs(),
  };
}
