import jsonataLib, { type Expression } from "jsonata";
const jsonata =
  typeof jsonataLib === "function"
    ? jsonataLib
    : (jsonataLib as unknown as { default: typeof jsonataLib }).default;

export async function evalExpr(
  expressionStr: string,
  context: Record<string, unknown>,
  timeoutMs = 500,
): Promise<unknown> {
  const trimmed = expressionStr.trim();
  if (trimmed === "") {
    return undefined;
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;

  let expression: Expression;
  try {
    expression = jsonata(trimmed);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSONata expression "${trimmed}": ${msg}`);
  }

  const evalPromise = Promise.resolve(expression.evaluate(context));

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      reject(
        new Error(
          `Expression evaluation timed out after ${timeoutMs}ms: "${trimmed}"`,
        ),
      );
    }, timeoutMs);
  });

  try {
    const result = await Promise.race([evalPromise, timeoutPromise]);
    return result;
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}

export async function renderTemplate(
  template: string,
  context: Record<string, unknown>,
  timeoutMs = 500,
): Promise<string> {
  if (!template || typeof template !== "string") {
    return "";
  }

  const tagPattern = /\{\{\s*([\s\S]*?)\s*\}\}/g;
  const matches = [...template.matchAll(tagPattern)];

  if (matches.length === 0) {
    return template;
  }

  let result = template;
  for (const match of matches) {
    const fullTag = match[0];
    const exprText = match[1];

    let val: unknown;
    try {
      val = await evalExpr(exprText, context, timeoutMs);
    } catch {
      val = "";
    }

    const strVal =
      val === undefined || val === null
        ? ""
        : typeof val === "object"
          ? JSON.stringify(val)
          : String(val);

    result = result.replace(fullTag, strVal);
  }

  return result;
}

export async function resolveTemplateOrValue(
  value: unknown,
  context: Record<string, unknown>,
  timeoutMs = 500,
): Promise<unknown> {
  if (typeof value === "string") {
    const trimmed = value.trim();
    // If it is exactly {{ expr }}, return the raw typed evaluation result
    const singleMatch = trimmed.match(/^\{\{\s*([^{}]+?)\s*\}\}$/);
    if (singleMatch) {
      return await evalExpr(singleMatch[1], context, timeoutMs);
    }
    return await renderTemplate(value, context, timeoutMs);
  }

  if (Array.isArray(value)) {
    const resolvedArray: unknown[] = [];
    for (const item of value) {
      resolvedArray.push(
        await resolveTemplateOrValue(item, context, timeoutMs),
      );
    }
    return resolvedArray;
  }

  if (typeof value === "object" && value !== null) {
    const resolvedObj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      resolvedObj[k] = await resolveTemplateOrValue(v, context, timeoutMs);
    }
    return resolvedObj;
  }

  return value;
}
