export type Guard<Value> = (value: unknown) => value is Value;
export type Guarded<Checked> = Checked extends Guard<infer Value> ? Value : never;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export const isText: Guard<string> = (value): value is string => typeof value === "string";
export const isCount: Guard<number> = (value): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
export const isFlag: Guard<boolean> = (value): value is boolean => typeof value === "boolean";
export const isNothing: Guard<undefined> = (value): value is undefined => value === undefined || value === null;

export const listOf =
  <Item>(isItem: Guard<Item>): Guard<Item[]> =>
  (value): value is Item[] =>
    Array.isArray(value) && value.every((item) => isItem(item));

export const maybe =
  <Value>(isValue: Guard<Value>): Guard<Value | null> =>
  (value): value is Value | null =>
    value === null || isValue(value);

export const oneOf =
  <const Options extends readonly string[]>(options: Options): Guard<Options[number]> =>
  (value): value is Options[number] =>
    isText(value) && options.includes(value);

export const shape =
  <Fields extends Record<string, Guard<unknown>>>(fields: Fields): Guard<{ [Name in keyof Fields]: Guarded<Fields[Name]> }> =>
  (value): value is { [Name in keyof Fields]: Guarded<Fields[Name]> } =>
    isRecord(value) && Object.entries(fields).every(([name, isField]) => isField(value[name]));

export const check = <Value>(isValue: Guard<Value>, value: unknown, source: string): Value => {
  if (!isValue(value)) throw new Error(`Keepsake couldn't read ${source}. Reopen Keepsake.`);
  return value;
};

export const decode = <Value>(isValue: Guard<Value>, json: string, source: string): Value => {
  const value: unknown = JSON.parse(json);
  return check(isValue, value, source);
};
