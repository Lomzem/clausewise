/** @import { Rule, Scope } from 'eslint' */
/** @import * as ESTree from 'estree' */

const FIXED_TIME_LIMIT =
  'Speed checks compare two times measured in the same run, never a time with a fixed limit: GitHub runners differ by about 1.5x. Use expectLinear or expectRatioBelow from scripts/speed.ts.';
const FILE_URL_PATHNAME =
  'A file URL pathname keeps %20 and other escapes, so the path breaks in a directory with a space. Use fileURLToPath(new URL(…, import.meta.url)) or import.meta.dirname.';
export const FAST_LANE_TEST =
  'A *.test.ts file runs in the 10 s fast lane. A test that starts ESLint, jsdom, pdf.js, or a browser goes in a *.verify.ts file under test:layout, test:import, or test:lint-rules.';

const HEAVY_MODULE =
  /^(eslint|jsdom|pdfjs-dist|@playwright\/test|playwright(-core)?)(\/|$)/;
const TIME_NAME =
  /^(ms|elapsed|duration|millis|seconds|nanos|time)$|[a-z0-9](Ms|MS|Millis|Seconds|Nanos|Elapsed|Duration|Time)$|_(ms|millis|seconds|elapsed|duration|time)$/;
const TIMER_FUNCTION = /(^t|[a-z]T)ime$/;
const CONSTANT_NAME = /^[A-Z][A-Z0-9_]*$/;
const UPPER_BOUND = /^toBeLessThan(OrEqual)?$/;
const LOWER_BOUND = /^toBeGreaterThan(OrEqual)?$/;
const COMPARISON = new Set(['<', '<=', '>', '>=']);
const ORDER_PRESERVING = new Set([
  'at',
  'concat',
  'filter',
  'find',
  'findLast',
  'pop',
  'reverse',
  'shift',
  'slice',
  'sort',
  'toReversed',
  'toSorted'
]);

/** @typedef {'time' | 'ratio' | 'fixed' | 'unknown'} Kind */
/** @typedef {ESTree.Node & { parent?: ESTree.Node }} AnyNode */

/** @param {Kind[]} kinds @returns {Kind} */
const join = (kinds) => {
  if (kinds.includes('time')) return 'time';
  if (kinds.includes('ratio')) return 'ratio';
  if (kinds.length > 0 && kinds.every((kind) => kind === 'fixed'))
    return 'fixed';
  return 'unknown';
};

/** @param {AnyNode} node @returns {AnyNode} */
const unwrap = (node) => {
  let current = /** @type {any} */ (node);
  while (
    [
      'TSNonNullExpression',
      'TSAsExpression',
      'TSSatisfiesExpression',
      'TSTypeAssertion',
      'ChainExpression',
      'AwaitExpression'
    ].includes(current.type)
  ) {
    current = current.expression ?? current.argument;
  }
  return current;
};

/** @param {AnyNode} node @param {string} object @param {string} property */
const isMember = (node, object, property) =>
  node.type === 'MemberExpression' &&
  !node.computed &&
  node.object.type === 'Identifier' &&
  node.object.name === object &&
  node.property.type === 'Identifier' &&
  node.property.name === property;

/** @param {ESTree.Expression | ESTree.Super} callee */
const isClock = (callee) =>
  isMember(callee, 'performance', 'now') ||
  isMember(callee, 'Date', 'now') ||
  isMember(callee, 'Bun', 'nanoseconds') ||
  isMember(callee, 'process', 'hrtime') ||
  (callee.type === 'MemberExpression' &&
    isMember(callee.object, 'process', 'hrtime') &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'bigint');

/** @param {AnyNode} node */
const isImportMetaUrl = (node) =>
  node.type === 'MemberExpression' &&
  node.object.type === 'MetaProperty' &&
  node.object.meta.name === 'import' &&
  node.property.type === 'Identifier' &&
  node.property.name === 'url';

/** @param {Scope.Scope} scope @param {string} name */
const findVariable = (scope, name) => {
  for (let current = /** @type {Scope.Scope | null} */ (scope); current;) {
    const variable = current.set.get(name);
    if (variable) return variable;
    current = current.upper;
  }
  return undefined;
};

/** @param {Scope.Variable} variable */
const writtenValues = (variable) =>
  variable.references.flatMap((reference) =>
    reference.writeExpr ? [/** @type {AnyNode} */ (reference.writeExpr)] : []
  );

/** @param {AnyNode} node @returns {AnyNode[]} */
const returnedValues = (node) => {
  if (
    node.type !== 'FunctionDeclaration' &&
    node.type !== 'FunctionExpression' &&
    node.type !== 'ArrowFunctionExpression'
  )
    return [];
  if (node.body.type !== 'BlockStatement') return [node.body];
  /** @type {AnyNode[]} */
  const values = [];
  /** @param {unknown} child */
  const visit = (child) => {
    if (Array.isArray(child)) return child.forEach(visit);
    if (!child || typeof child !== 'object' || !('type' in child)) return;
    const current = /** @type {AnyNode} */ (child);
    if (/Function/.test(current.type)) return;
    if (current.type === 'ReturnStatement' && current.argument)
      values.push(current.argument);
    for (const [key, value] of Object.entries(current))
      if (key !== 'parent') visit(value);
  };
  visit(node.body.body);
  return values;
};

/** @param {Scope.Variable | undefined} variable @returns {AnyNode | undefined} */
const functionOf = (variable) => {
  const definition = variable?.defs[0];
  if (!definition) return undefined;
  if (definition.type === 'FunctionName') return definition.node;
  if (definition.type === 'Variable' && definition.node.init)
    return /** @type {AnyNode} */ (definition.node.init);
  return undefined;
};

/** @param {Rule.RuleContext} context */
const kindOf = (context) => {
  const seen = new Set();

  /** @param {AnyNode} raw @returns {Kind} */
  const classify = (raw) => {
    const node = unwrap(raw);
    switch (node.type) {
      case 'Literal':
        return typeof node.value === 'number' || typeof node.value === 'bigint'
          ? 'fixed'
          : 'unknown';
      case 'UnaryExpression':
        return node.operator === '-' || node.operator === '+'
          ? classify(node.argument)
          : 'unknown';
      case 'BinaryExpression':
        return binary(
          node.operator,
          classify(/** @type {AnyNode} */ (node.left)),
          classify(node.right)
        );
      case 'ConditionalExpression':
        return join([classify(node.consequent), classify(node.alternate)]);
      case 'AssignmentExpression':
        return classify(node.right);
      case 'ArrayExpression':
        return join(
          node.elements.flatMap((element) =>
            element && element.type !== 'SpreadElement'
              ? [classify(element)]
              : []
          )
        );
      case 'Identifier':
        return identifier(node);
      case 'MemberExpression':
        return member(node);
      case 'CallExpression':
        return call(node);
      default:
        return 'unknown';
    }
  };

  /** @param {string} operator @param {Kind} left @param {Kind} right @returns {Kind} */
  const binary = (operator, left, right) => {
    if (left === 'fixed' && right === 'fixed') return 'fixed';
    if (operator === '/') {
      if (left === 'time' && right === 'time') return 'ratio';
      if (right === 'fixed' && (left === 'time' || left === 'ratio'))
        return left;
      return 'unknown';
    }
    if (operator === '*' || operator === '+' || operator === '-') {
      const kind = join([left, right]);
      if (kind === 'time') return 'time';
      if (kind === 'ratio' && (left === 'fixed' || right === 'fixed'))
        return 'ratio';
    }
    return 'unknown';
  };

  /** @param {ESTree.Identifier} node @returns {Kind} */
  const identifier = (node) => {
    if (node.name === 'Infinity') return 'fixed';
    const variable = findVariable(context.sourceCode.getScope(node), node.name);
    /** @type {Kind} */
    let kind = 'unknown';
    if (variable && !seen.has(variable)) {
      seen.add(variable);
      kind = join(writtenValues(variable).map(classify));
      seen.delete(variable);
    }
    if (kind !== 'unknown') return kind;
    if (CONSTANT_NAME.test(node.name)) return 'fixed';
    if (TIME_NAME.test(node.name)) return 'time';
    return 'unknown';
  };

  /** @param {ESTree.MemberExpression} node @returns {Kind} */
  const member = (node) => {
    if (node.computed) return classify(/** @type {AnyNode} */ (node.object));
    if (node.property.type !== 'Identifier') return 'unknown';
    if (TIME_NAME.test(node.property.name)) return 'time';
    if (
      node.object.type === 'Identifier' &&
      CONSTANT_NAME.test(node.object.name)
    )
      return 'fixed';
    return 'unknown';
  };

  /** @param {ESTree.CallExpression} node @returns {Kind} */
  const call = (node) => {
    const { callee } = node;
    if (isClock(callee)) return 'time';
    const args = node.arguments.flatMap((arg) =>
      arg.type === 'SpreadElement' ? [] : [/** @type {AnyNode} */ (arg)]
    );
    if (callee.type === 'Identifier') {
      if (callee.name === 'Number' || callee.name === 'parseFloat')
        return args[0] ? classify(args[0]) : 'unknown';
      const variable = findVariable(
        context.sourceCode.getScope(node),
        callee.name
      );
      const fn = functionOf(variable);
      if (fn && variable && !seen.has(variable)) {
        seen.add(variable);
        const kind = join(returnedValues(fn).map(classify));
        seen.delete(variable);
        return kind;
      }
      return TIMER_FUNCTION.test(callee.name) ? 'time' : 'unknown';
    }
    if (callee.type !== 'MemberExpression' || callee.computed) return 'unknown';
    if (callee.property.type !== 'Identifier') return 'unknown';
    const method = callee.property.name;
    if (callee.object.type === 'Identifier' && callee.object.name === 'Math')
      return join(args.map(classify));
    if (method === 'map' || method === 'flatMap')
      return args[0]
        ? join(returnedValues(unwrap(args[0])).map(classify))
        : 'unknown';
    if (ORDER_PRESERVING.has(method))
      return classify(/** @type {AnyNode} */ (callee.object));
    return 'unknown';
  };

  return classify;
};

/** @param {AnyNode} node @returns {ESTree.CallExpression | undefined} */
const expectCall = (node) => {
  const call = unwrap(node);
  if (call.type !== 'CallExpression') return undefined;
  const { callee } = call;
  const isExpect = callee.type === 'Identifier' && callee.name === 'expect';
  const isAssert =
    (callee.type === 'Identifier' && callee.name === 'assert') ||
    isMember(callee, 'assert', 'ok');
  return isExpect || isAssert ? call : undefined;
};

/** @type {Rule.RuleModule} */
const fixedTimeLimit = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { fixedTimeLimit: FIXED_TIME_LIMIT }
  },
  create(context) {
    const classify = kindOf(context);
    /** @param {AnyNode | undefined} time @param {AnyNode | undefined} limit */
    const timeAgainstFixed = (time, limit) =>
      !!time &&
      !!limit &&
      time.type !== 'SpreadElement' &&
      limit.type !== 'SpreadElement' &&
      classify(time) === 'time' &&
      classify(limit) === 'fixed';
    return {
      CallExpression(node) {
        const asserted = expectCall(node);
        const [argument] = asserted?.arguments ?? [];
        if (
          asserted &&
          argument?.type === 'BinaryExpression' &&
          COMPARISON.has(argument.operator) &&
          (timeAgainstFixed(
            /** @type {AnyNode} */ (argument.left),
            argument.right
          ) ||
            timeAgainstFixed(
              argument.right,
              /** @type {AnyNode} */ (argument.left)
            ))
        ) {
          context.report({ node, messageId: 'fixedTimeLimit' });
          return;
        }
        const { callee } = node;
        if (
          callee.type !== 'MemberExpression' ||
          callee.computed ||
          callee.property.type !== 'Identifier'
        )
          return;
        const matcher = callee.property.name;
        const subject = expectCall(/** @type {AnyNode} */ (callee.object));
        if (!subject || subject.callee.type !== 'Identifier') return;
        const value = /** @type {AnyNode | undefined} */ (subject.arguments[0]);
        const bound = /** @type {AnyNode | undefined} */ (node.arguments[0]);
        if (
          (UPPER_BOUND.test(matcher) && timeAgainstFixed(value, bound)) ||
          (LOWER_BOUND.test(matcher) && timeAgainstFixed(bound, value))
        )
          context.report({ node, messageId: 'fixedTimeLimit' });
      }
    };
  }
};

/** @type {Rule.RuleModule} */
const fileUrlPathname = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { fileUrlPathname: FILE_URL_PATHNAME }
  },
  create(context) {
    const seen = new Set();
    /** @param {AnyNode} raw @returns {boolean} */
    const isModuleUrl = (raw) => {
      const node = unwrap(raw);
      if (isImportMetaUrl(node)) return true;
      if (
        node.type === 'NewExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'URL'
      )
        return node.arguments.some(
          (arg) =>
            arg.type !== 'SpreadElement' &&
            isModuleUrl(/** @type {AnyNode} */ (arg))
        );
      if (node.type !== 'Identifier') return false;
      const variable = findVariable(
        context.sourceCode.getScope(node),
        node.name
      );
      if (!variable || seen.has(variable)) return false;
      seen.add(variable);
      const values = writtenValues(variable);
      const result = values.length > 0 && values.every(isModuleUrl);
      seen.delete(variable);
      return result;
    };
    return {
      MemberExpression(node) {
        if (
          !node.computed &&
          node.property.type === 'Identifier' &&
          node.property.name === 'pathname' &&
          isModuleUrl(/** @type {AnyNode} */ (node.object))
        )
          context.report({ node, messageId: 'fileUrlPathname' });
      }
    };
  }
};

/** @type {Rule.RuleModule} */
const fastLaneImports = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { fastLaneImport: `'{{name}}': ${FAST_LANE_TEST}` }
  },
  create(context) {
    /** @param {AnyNode} node @param {AnyNode | null | undefined} source */
    const check = (node, source) => {
      if (!source) return;
      const name =
        source.type === 'Literal'
          ? source.value
          : source.type === 'TemplateLiteral' && source.expressions.length === 0
            ? source.quasis[0]?.value.cooked
            : undefined;
      if (typeof name === 'string' && HEAVY_MODULE.test(name))
        context.report({ node, messageId: 'fastLaneImport', data: { name } });
    };
    /** @param {any} node */
    const typeOnly = (node) =>
      node.importKind === 'type' ||
      node.exportKind === 'type' ||
      (node.specifiers?.length > 0 &&
        node.specifiers.every(
          (/** @type {any} */ specifier) =>
            specifier.importKind === 'type' || specifier.exportKind === 'type'
        ));
    return {
      ImportDeclaration(node) {
        if (!typeOnly(node)) check(node, node.source);
      },
      ExportNamedDeclaration(node) {
        if (!typeOnly(node)) check(node, node.source);
      },
      ExportAllDeclaration(node) {
        if (!typeOnly(node)) check(node, node.source);
      },
      ImportExpression(node) {
        check(node, /** @type {AnyNode} */ (node.source));
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require')
          check(node, /** @type {AnyNode | undefined} */ (node.arguments[0]));
      }
    };
  }
};

export default {
  meta: { name: 'clausewise' },
  rules: {
    'fixed-time-limit': fixedTimeLimit,
    'file-url-pathname': fileUrlPathname,
    'fast-lane-imports': fastLaneImports
  }
};
