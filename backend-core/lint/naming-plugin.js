/*
 * Two rules of AGENTS.md that no rule of oxlint covers, as a local plugin
 * (https://oxc.rs/docs/guide/usage/linter/js-plugins.html, alpha). A plugin
 * sees the syntax and no types: `boolean-name` checks the declarations whose
 * boolean is written in the code, and the review checks the rest.
 */

/** The name of a boolean, or of a function that returns one. */
const BOOLEAN_NAME =
  /^(?:is|has|can|are|should)(?:[A-Z0-9_]|$)|^(?:IS|HAS|CAN|ARE|SHOULD)_/;

/** A value written as a code or an enum value: `NOT_FOUND`, `REGULAR`. */
const CONSTANT_VALUE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$|^[A-Z]{4,}$/;

const COMPARISONS = new Set([
  '===',
  '!==',
  '==',
  '!=',
  '<',
  '>',
  '<=',
  '>=',
  'instanceof',
  'in',
]);

/** Methods of the language that answer a boolean. */
const PREDICATES = new Set([
  'every',
  'has',
  'includes',
  'some',
  'startsWith',
  'endsWith',
  'test',
  'isArray',
  'isFinite',
  'isInteger',
  'isNaN',
  'isSafeInteger',
]);

/** Whether an expression is a boolean as far as its syntax says. */
function isBooleanExpression(node) {
  switch (node?.type) {
    case 'Literal':
      return typeof node.value === 'boolean';
    case 'UnaryExpression':
      return node.operator === '!';
    case 'BinaryExpression':
      return COMPARISONS.has(node.operator);
    case 'LogicalExpression':
      return isBooleanExpression(node.left) && isBooleanExpression(node.right);
    case 'CallExpression': {
      const { callee } = node;
      const name =
        callee.type === 'MemberExpression' ? callee.property.name : callee.name;
      return (
        PREDICATES.has(name) || (name !== undefined && BOOLEAN_NAME.test(name))
      );
    }
    default:
      return false;
  }
}

/** Whether a type annotation says boolean, a promise of one, or a predicate. */
function isBooleanType(type) {
  if (!type) return false;
  if (type.type === 'TSBooleanKeyword' || type.type === 'TSTypePredicate')
    return true;
  if (type.type === 'TSUnionType') {
    const rest = type.types.filter(
      (t) => t.type !== 'TSNullKeyword' && t.type !== 'TSUndefinedKeyword',
    );
    return rest.length > 0 && rest.every(isBooleanType);
  }
  return (
    type.type === 'TSTypeReference' &&
    type.typeName.name === 'Promise' &&
    isBooleanType(type.typeArguments?.params[0])
  );
}

const annotationOf = (node) => node?.typeAnnotation?.typeAnnotation;

const isFunction = (node) =>
  node?.type === 'ArrowFunctionExpression' ||
  node?.type === 'FunctionExpression';

/** Whether a function says, by its type or its body, that it answers a boolean. */
const answersBoolean = (fn) =>
  isBooleanType(fn.returnType?.typeAnnotation) ||
  (fn.body?.type !== 'BlockStatement' && isBooleanExpression(fn.body));

const booleanName = {
  meta: {
    schema: [{ type: 'object', properties: { allow: { type: 'array' } } }],
    messages: {
      name: "'{{name}}' is a boolean, or answers one: its name starts with is, has, can, are or should (AGENTS.md).",
    },
  },
  create(context) {
    const allowed = new Set(context.options[0]?.allow ?? []);
    const check = (id) => {
      if (id?.type !== 'Identifier' || allowed.has(id.name)) return;
      if (!BOOLEAN_NAME.test(id.name)) {
        context.report({
          node: id,
          messageId: 'name',
          data: { name: id.name },
        });
      }
    };
    const checkParameters = (fn) => {
      for (const parameter of fn.params ?? []) {
        const id =
          parameter.type === 'TSParameterProperty'
            ? parameter.parameter
            : parameter;
        const target = id.type === 'AssignmentPattern' ? id.left : id;
        if (
          isBooleanType(annotationOf(target)) ||
          (id.type === 'AssignmentPattern' && isBooleanExpression(id.right))
        ) {
          check(target);
        }
      }
    };
    const checkFunction = (node) => {
      checkParameters(node);
      if (node.id && answersBoolean(node)) check(node.id);
    };
    const checkMember = (node, type) => {
      if (isBooleanType(type)) check(node.key);
    };
    return {
      VariableDeclarator(node) {
        const { id, init } = node;
        if (
          isBooleanType(annotationOf(id)) ||
          isBooleanExpression(init) ||
          (isFunction(init) && answersBoolean(init))
        ) {
          check(id);
        }
      },
      FunctionDeclaration: checkFunction,
      FunctionExpression: checkParameters,
      ArrowFunctionExpression: checkParameters,
      TSMethodSignature(node) {
        checkParameters(node);
        checkMember(node, node.returnType?.typeAnnotation);
      },
      TSFunctionType: checkParameters,
      MethodDefinition(node) {
        checkMember(node, node.value.returnType?.typeAnnotation);
      },
      PropertyDefinition(node) {
        if (
          isBooleanType(annotationOf(node)) ||
          isBooleanExpression(node.value)
        )
          check(node.key);
      },
      TSPropertySignature(node) {
        const type = annotationOf(node);
        checkMember(
          node,
          type?.type === 'TSFunctionType'
            ? type.returnType?.typeAnnotation
            : type,
        );
      },
    };
  },
};

/** Whether a literal is where a value is defined or shown, not used. */
function isDefinitionOrExample(node) {
  const { parent } = node;
  // A type: the compiler checks it where the value is used.
  if (parent.type === 'TSLiteralType') return true;
  // The first argument of `get` is a key of the environment or of the
  // request context, which the compiler checks.
  if (parent.type === 'CallExpression') {
    return (
      parent.callee.property?.name === 'get' && parent.arguments[0] === node
    );
  }
  for (let current = node; current.parent; current = current.parent) {
    const owner = current.parent;
    // An example of the OpenAPI document.
    if (owner.type === 'Property' && owner.key.name === 'example') return true;
    // A constant: a value of an object declared `as const`.
    if (
      owner.type === 'TSAsExpression' &&
      owner.typeAnnotation.typeName?.name === 'const'
    ) {
      return current.type === 'ObjectExpression';
    }
    if (owner.type === 'TSSatisfiesExpression') continue;
    if (
      !['Property', 'ObjectExpression', 'ArrayExpression'].includes(owner.type)
    )
      return false;
  }
  return false;
}

const constantLiteral = {
  meta: {
    messages: {
      literal:
        "'{{value}}' is written by hand: use the constant that defines it (AGENTS.md).",
    },
  },
  create(context) {
    return {
      Literal(node) {
        if (typeof node.value !== 'string' || !CONSTANT_VALUE.test(node.value))
          return;
        if (isDefinitionOrExample(node)) return;
        context.report({
          node,
          messageId: 'literal',
          data: { value: node.value },
        });
      },
    };
  },
};

export default {
  meta: { name: 'naming' },
  rules: { 'boolean-name': booleanName, 'constant-literal': constantLiteral },
};
