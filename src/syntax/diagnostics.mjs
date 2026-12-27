/**
 * @fileoverview Closed diagnostic codes for the v2 parser.
 *
 * Codes are part of the formatter's external behaviour (editor surfaces,
 * tests, future compiler mapping), so they live in one frozen registry
 * instead of string literals at fail sites. The set grows per grammar
 * family as the parser lands; lint codes join in the lint phase and will
 * be mapped to stock diagnostic codes there.
 *
 * @typedef {{
 *   phase: "parse", code: string, message: string,
 *   start: number, end: number, line: number, column: number
 * }} ParseDiagnostic
 */

export const PARSE_DIAGNOSTIC_CODES = Object.freeze({
  ExpectedExpression: "expected-expression",
  UnexpectedStatementStart: "unexpected-statement",
  ExpectedIdentifier: "expected-identifier",
  ExpectedBlock: "expected-block",
  UnterminatedBlock: "unterminated-block",
  UnterminatedDelimited: "unterminated-delimited",
  UnexpectedClosingDelimiter: "unexpected-close",
  ExpectedControlBlock: "expected-control-block",
  AssignmentInCondition: "assignment-in-condition",
  OrphanElse: "orphan-else",
  ElseLineBreak: "else-line-break",
  ExpectedSwitchBlock: "expected-switch-block",
  ExpectedSwitchClause: "expected-switch-clause",
  ExpectedSwitchColon: "expected-switch-colon",
  UnexpectedSwitchClause: "unexpected-switch-clause",
  ExpectedCaseExpression: "expected-case-expression",
  ExpectedParameterSeparator: "expected-parameter-separator",
  ExpectedParameterType: "expected-parameter-type",
  ExpectedParameterListClose: "expected-parameter-list-close",
  ExpectedBasicLiteralDefault: "expected-basic-literal-default",
  UnexpectedEventParameterDefault: "unexpected-event-parameter-default",
  UnexpectedOutInEventParameters: "unexpected-out-in-event-parameters",
  ExpectedVarAfterOut: "expected-var-after-out",
  AsyncResultNotAllowed: "async-result-not-allowed",
  ExpectedImportAlias: "expected-import-alias",
  ExpectedImportFrom: "expected-import-from",
  ExpectedImportTarget: "expected-import-target",
  ExpectedGraphName: "expected-graph-name",
  ExpectedFunctionBody: "expected-function-body",
  InvalidIndexTarget: "invalid-index-target",
  MisplacedDecorator: "misplaced-decorator",
  VarFieldInGraph: "var-field-in-graph",
  UnexpectedTopLevel: "unexpected-top-level",
  ExpectedMemberName: "expected-member-name",
  ExpectedFieldType: "expected-field-type",
  ExpectedToken: "expected-token",
  InvalidOperatorSequence: "invalid-operator-sequence",
  MissingImport: "missing-import",
  ExpectedStructField: "expected-struct-field",
  InvalidLocalizedString: "invalid-localized-string",
  InvalidDecorator: "invalid-decorator",
  InvalidTypeArguments: "invalid-type-arguments",
  ExpectedTrailingComma: "expected-trailing-comma",
  UnexpectedTrailingComma: "unexpected-trailing-comma",
  IsolatedClose: "isolated-close",
  LeadingContinuation: "leading-continuation",
  ExpectedClosingParenHug: "expected-closing-paren-hug",
});
