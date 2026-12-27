"use strict";

function isSurrogatePair(source, boundary) {
  const before = source.charCodeAt(boundary - 1);
  const after = source.charCodeAt(boundary);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

/** Keep the edit away from unchanged prefixes and suffixes when possible. */
function minimalEdit(document, output, vscode) {
  const original = document.getText();

  if (original === output) {
    return [];
  }

  let start = 0;

  while (start < original.length && start < output.length && original[start] === output[start]) {
    start += 1;
  }

  let oldEnd = original.length;
  let newEnd = output.length;

  while (oldEnd > start && newEnd > start && original[oldEnd - 1] === output[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  // NOTE: VS Code offsets use UTF-16. Never split a CRLF or surrogate pair
  // when a matching prefix or suffix meets only half of that unit.
  if (start > 0 && (original.slice(start - 1, start + 1) === "\r\n" ||
      isSurrogatePair(original, start))) {
    start -= 1;
  }

  if (oldEnd < original.length && (original.slice(oldEnd - 1, oldEnd + 1) === "\r\n" ||
      isSurrogatePair(original, oldEnd))) {
    oldEnd += 1;
    newEnd += 1;
  }

  const range = new vscode.Range(document.positionAt(start), document.positionAt(oldEnd));
  return [vscode.TextEdit.replace(range, output.slice(start, newEnd))];
}

/** ASCII newline codes for fast EOL scanning without allocating regex match arrays. */
const CHAR_LF = 10; // '\n' Line Feed
const CHAR_CR = 13; // '\r' Carriage Return

/**
 * Scans a formatted output string to determine whether its line endings are uniformly LF, CRLF, or mixed.
 * Avoids allocating arrays of matched newline strings on large documents.
 *
 * @param {string} text - Formatted source string.
 * @returns {{ isMixed: boolean, eol: "\r\n" | "\n" | null }}
 */
function checkEolConsistency(text) {
  let hasLf = false;
  let hasCrlf = false;
  let hasCr = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === CHAR_CR) {
      if (i + 1 < text.length && text.charCodeAt(i + 1) === CHAR_LF) {
        hasCrlf = true;
        i += 1;
      } else {
        hasCr = true;
      }
    } else if (ch === CHAR_LF) {
      hasLf = true;
    }
  }

  if (hasCr || (hasLf && hasCrlf)) {
    return { isMixed: true, eol: null };
  }
  return { isMixed: false, eol: hasCrlf ? "\r\n" : hasLf ? "\n" : null };
}

/** VS Code has one EOL mode per document, while the core can preserve mixed bytes. */
function editorEdits(document, output, vscode, { allowEolChange = false } = {}) {
  const replacements = minimalEdit(document, output, vscode);

  if (replacements.length === 0) {
    return { edits: [], error: null, targetEol: null };
  }

  const { isMixed, eol } = checkEolConsistency(output);

  if (isMixed) {
    return {
      edits: [],
      error: "VS Code cannot preserve mixed or CR-only line endings in this file. Use the CLI.",
      targetEol: null,
    };
  }

  const targetEol = eol === "\r\n" ? vscode.EndOfLine.CRLF : vscode.EndOfLine.LF;
  const needsEolChange = eol && document.eol !== targetEol;

  if (needsEolChange && !allowEolChange) {
    return {
      edits: [],
      error: "Set the document line ending to match project config, then format. The manual FC Format command can convert it.",
      targetEol: null,
    };
  }

  return {
    edits: replacements,
    error: null,
    targetEol: needsEolChange ? targetEol : null,
  };
}

/**
 * Compute range-isolated text edits between document and formatted output.
 *
 * @param {vscode.TextDocument} document
 * @param {string} output - Full-context formatted source.
 * @param {vscode.Range} range - User selected range in editor.
 * @param {typeof import("vscode")} vscode
 * @param {object} core - Formatter core containing computeLineHunks.
 * @returns {vscode.TextEdit[]}
 */
function rangeEdits(document, output, range, vscode, core) {
  const original = document.getText();

  if (original === output || !core?.computeLineHunks) {
    return [];
  }

  const hunks = core.computeLineHunks(original, output);

  if (hunks.length === 0) {
    return [];
  }

  // Expand user selection to whole line bounds
  const selStartLine = range.start.line;
  let selEndLine = range.end.line;

  if (range.end.character === 0 && range.end.line > range.start.line) {
    selEndLine = range.end.line - 1;
  }

  const totalLines = document.lineCount ?? original.split(/\r\n|\r|\n/).length;
  const edits = [];

  for (const hunk of hunks) {
    const hunkOldStart = hunk.oldStartLine;
    const hunkOldEnd = hunk.oldLineCount === 0
      ? hunkOldStart
      : hunkOldStart + hunk.oldLineCount - 1;

    // Check if hunk intersects with user's selected line range
    const intersects = hunk.oldLineCount === 0
      ? (hunkOldStart >= selStartLine && hunkOldStart <= selEndLine + 1)
      : (hunkOldStart <= selEndLine && hunkOldEnd >= selStartLine);

    if (!intersects) {
      continue;
    }

    // Determine the VS Code Range to replace
    let editStart;
    let editEnd;

    if (hunk.oldLineCount === 0) {
      // Pure insertion
      if (hunkOldStart >= totalLines) {
        editStart = document.positionAt(original.length);
        editEnd = editStart;
      } else {
        editStart = new vscode.Position(hunkOldStart, 0);
        editEnd = editStart;
      }
    } else {
      // Replacement or deletion
      editStart = new vscode.Position(hunkOldStart, 0);

      if (hunkOldStart + hunk.oldLineCount >= totalLines) {
        editEnd = document.positionAt(original.length);
      } else {
        editEnd = new vscode.Position(hunkOldStart + hunk.oldLineCount, 0);
      }
    }

    edits.push(vscode.TextEdit.replace(new vscode.Range(editStart, editEnd), hunk.newText));
  }

  return edits;
}

module.exports = { minimalEdit, editorEdits, rangeEdits, checkEolConsistency };
