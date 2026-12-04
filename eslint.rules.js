/** @import { Rule, Scope } from 'eslint' */
/** @import * as ESTree from 'estree' */

const FIXED_TIME_LIMIT =
  'Speed checks compare two times measured in the same run, never a time with a fixed limit: GitHub runners differ by about 1.5x. Use expectLinear or expectRatioBelow from scripts/speed.ts.';
const FILE_URL_PATHNAME =
  'A file URL pathname keeps %20 and other escapes, so the path breaks in a directory with a space. Use fileURLToPath(new URL(…, import.meta.url)) or import.meta.dirname.';
export const FAST_LANE_TEST =
  'bun test runs every *.test.*, *_test.*, *.spec.*, and *_spec.* file in the 10 s fast lane. A test that starts ESLint, jsdom, pdf.js, or a browser goes in a *.verify.ts file under test:layout, test:import, or test:lint-rules.';

const HEAVY_MODULE =
  /^(eslint|jsdom|pdfjs-dist|@playwright\/test|playwright(-core)?)(\/|$)/;
const TIME_NAME =
  /^(ms|elapsed|duration|millis|seconds|nanos|time)$|[a-z0-9](Ms|MS|Millis|Seconds|Nanos|Elapsed|Duration|Time)$|_(ms|millis|seconds|elapsed|duration|time)$/;
const CONSTANT_NAME = /^[A-Z][A-Z0-9_]*$/;
const UPPER_BOUND = /^toBeLessThan(OrEqual)?$/;
const LOWER_BOUND = /^toBeGreaterThan(OrEqual)?$/;
const NEGATED_COMPARISON = /** @type {Record<string, string>} */ ({
  '<': '>=',
  '<=': '>',
  '>': '<=',
  '>=': '<'
});
const URL_SCHEME = /^\s*([a-z][a-z0-9+.-]*):/i;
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

/** @typedef {'time' | 'ratio' | 'stamp' | 'fixed' | 'unknown'} Kind */
/** @typedef {ESTree.Node & { parent?: ESTree.Node }} AnyNode */

/** @param {Kind[]} kinds @returns {Kind} */
const join = (kinds) => {
  if (kinds.includes('time')) return 'time';
  if (kinds.includes('ratio')) return 'ratio';
  if (kinds.includes('stamp')) return 'stamp';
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
const isStamp = (callee) =>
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

/** @param {AnyNode} node @returns {string | undefined} */
const schemeOf = (node) => {
  const text =
    node.type === 'Literal'
      ? node.value
      : node.type === 'TemplateLiteral'
        ? node.quasis[0]?.value.cooked
        : undefined;
  return typeof text === 'string'
    ? URL_SCHEME.exec(text)?.[1]?.toLowerCase()
    : undefined;
};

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

/** @param {AnyNode} name */
const isDestructuredProperty = (name) => {
  let current = name;
  while (current.parent?.type === 'AssignmentPattern') current = current.parent;
  const property = /** @type {AnyNode | undefined} */ (current.parent);
  return (
    property?.type === 'Property' && property.parent?.type === 'ObjectPattern'
  );
};

/** @param {Scope.Variable | undefined} variable */
const holdsProperty = (variable) =>
  !!variable &&
  (variable.defs.some((definition) =>
    isDestructuredProperty(/** @type {AnyNode} */ (definition.name))
  ) ||
    writtenValues(variable).some(
      (value) => unwrap(value).type === 'MemberExpression'
    ));

/** @param {ESTree.Property | ESTree.RestElement} property */
const propertyName = (property) => {
  if (property.type !== 'Property') return undefined;
  if (property.key.type === 'Literal') return property.key.value;
  return !property.computed && property.key.type === 'Identifier'
    ? property.key.name
    : undefined;
};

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
    if (left === 'stamp' || right === 'stamp') {
      if (operator === '-')
        return left === 'stamp' && right === 'fixed' ? 'stamp' : 'time';
      if (operator === '+') return 'stamp';
      return 'unknown';
    }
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
    if (TIME_NAME.test(node.name) && !holdsProperty(variable)) return 'time';
    return 'unknown';
  };

  /** @param {ESTree.MemberExpression} node @returns {Kind} */
  const member = (node) => {
    if (node.computed) return classify(/** @type {AnyNode} */ (node.object));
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
    const args = node.arguments.flatMap((arg) =>
      arg.type === 'SpreadElement' ? [] : [/** @type {AnyNode} */ (arg)]
    );
    if (isStamp(callee))
      return isMember(callee, 'process', 'hrtime') && args.length > 0
        ? 'time'
        : 'stamp';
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
      return 'unknown';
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
  return call.type === 'CallExpression' &&
    call.callee.type === 'Identifier' &&
    call.callee.name === 'expect'
    ? call
    : undefined;
};

/** @param {ESTree.Expression | ESTree.Super} callee */
const isAssert = (callee) =>
  (callee.type === 'Identifier' && callee.name === 'assert') ||
  isMember(callee, 'assert', 'ok');

/** @param {string} matcher @param {AnyNode | undefined} expected */
const assertsBoolean = (matcher, expected) =>
  matcher === 'toBeTruthy' ||
  matcher === 'toBeFalsy' ||
  (/^to(Be|Equal|StrictEqual)$/.test(matcher) &&
    expected?.type === 'Literal' &&
    typeof expected.value === 'boolean');

/** @param {string} matcher @param {AnyNode | undefined} expected */
const assertsFalse = (matcher, expected) =>
  matcher === 'toBeFalsy' ||
  (/^to(Be|Equal|StrictEqual)$/.test(matcher) &&
    expected?.type === 'Literal' &&
    expected.value === false);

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
    /** @param {AnyNode | undefined} raw @param {boolean} holds @returns {boolean} */
    const upperBoundComparison = (raw, holds) => {
      if (!raw || raw.type === 'SpreadElement') return false;
      const node = unwrap(raw);
      if (node.type === 'UnaryExpression' && node.operator === '!')
        return upperBoundComparison(node.argument, !holds);
      if (
        node.type !== 'BinaryExpression' ||
        !(node.operator in NEGATED_COMPARISON)
      )
        return false;
      const operator = holds
        ? node.operator
        : /** @type {string} */ (NEGATED_COMPARISON[node.operator]);
      const left = /** @type {AnyNode} */ (node.left);
      return operator.startsWith('<')
        ? timeAgainstFixed(left, node.right)
        : timeAgainstFixed(node.right, left);
    };
    return {
      CallExpression(node) {
        const { callee } = node;
        if (isAssert(callee)) {
          if (upperBoundComparison(node.arguments[0], true))
            context.report({ node, messageId: 'fixedTimeLimit' });
          return;
        }
        if (
          callee.type !== 'MemberExpression' ||
          callee.computed ||
          callee.property.type !== 'Identifier'
        )
          return;
        const matcher = callee.property.name;
        let object = /** @type {AnyNode} */ (callee.object);
        let negated = false;
        while (
          object.type === 'MemberExpression' &&
          !object.computed &&
          object.property.type === 'Identifier' &&
          object.property.name === 'not'
        ) {
          negated = !negated;
          object = /** @type {AnyNode} */ (object.object);
        }
        const subject = expectCall(object);
        if (!subject) return;
        const value = /** @type {AnyNode | undefined} */ (subject.arguments[0]);
        const bound = /** @type {AnyNode | undefined} */ (node.arguments[0]);
        const upper = UPPER_BOUND.test(matcher)
          ? !negated
          : LOWER_BOUND.test(matcher)
            ? negated
            : undefined;
        const flagged =
          upper === undefined
            ? assertsBoolean(matcher, bound) &&
              upperBoundComparison(
                value,
                assertsFalse(matcher, bound) === negated
              )
            : upper
              ? timeAgainstFixed(value, bound)
              : timeAgainstFixed(bound, value);
        if (flagged) context.report({ node, messageId: 'fixedTimeLimit' });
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
    /** @param {AnyNode} raw @returns {string | undefined} */
    const schemeIn = (raw) => {
      const node = unwrap(raw);
      if (node.type !== 'Identifier') return schemeOf(node);
      const variable = findVariable(
        context.sourceCode.getScope(node),
        node.name
      );
      const definition = variable?.defs[0];
      const declaration =
        /** @type {{ type: string, kind?: string } | null} */ (
          definition?.parent
        );
      const init =
        definition?.type === 'Variable' &&
        (declaration?.type === 'SvelteConstTag' ||
          declaration?.kind === 'const') &&
        definition.node.id.type === 'Identifier'
          ? definition.node.init
          : undefined;
      if (!variable || !init || seen.has(variable)) return undefined;
      seen.add(variable);
      const scheme = schemeIn(/** @type {AnyNode} */ (init));
      seen.delete(variable);
      return scheme;
    };
    /** @param {AnyNode | undefined} raw @returns {boolean} */
    const isModuleUrl = (raw) => {
      if (!raw || raw.type === 'SpreadElement') return false;
      const node = unwrap(raw);
      if (isImportMetaUrl(node)) return true;
      if (
        node.type === 'NewExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'URL'
      ) {
        const [input, base] = /** @type {AnyNode[]} */ (node.arguments);
        if (isModuleUrl(input)) return true;
        if (!isModuleUrl(base)) return false;
        const scheme = input && schemeIn(input);
        return scheme === undefined || scheme === 'file';
      }
      if (node.type !== 'Identifier') return false;
      const variable = findVariable(
        context.sourceCode.getScope(node),
        node.name
      );
      if (!variable || seen.has(variable)) return false;
      seen.add(variable);
      const result = writtenValues(variable).some(isModuleUrl);
      seen.delete(variable);
      return result;
    };
    return {
      MemberExpression(node) {
        const key = node.computed
          ? node.property.type === 'Literal'
            ? node.property.value
            : undefined
          : node.property.type === 'Identifier'
            ? node.property.name
            : undefined;
        if (
          key === 'pathname' &&
          isModuleUrl(/** @type {AnyNode} */ (node.object))
        )
          context.report({ node, messageId: 'fileUrlPathname' });
      },
      ObjectPattern(node) {
        const property = node.properties.find(
          (candidate) => propertyName(candidate) === 'pathname'
        );
        const parent = /** @type {AnyNode} */ (node).parent;
        const source =
          parent?.type === 'VariableDeclarator' && parent.id === node
            ? parent.init
            : (parent?.type === 'AssignmentExpression' ||
                  parent?.type === 'AssignmentPattern') &&
                parent.left === node
              ? parent.right
              : undefined;
        if (
          property &&
          isModuleUrl(/** @type {AnyNode | undefined} */ (source))
        )
          context.report({ node: property, messageId: 'fileUrlPathname' });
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
