import { twMerge } from "tailwind-merge";

export type ClassDictionary = Record<string, boolean | null | undefined>;
export type ClassValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | ClassDictionary
  | readonly ClassValue[];

function flattenClassValue(value: ClassValue, out: string[]): void {
  if (!value && value !== 0) return;

  if (typeof value === "string") {
    if (value.length > 0) out.push(value);
    return;
  }

  if (typeof value === "number") {
    out.push(String(value));
    return;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      flattenClassValue(value[i], out);
    }
    return;
  }

  if (typeof value === "object") {
    const dict = value as ClassDictionary;
    for (const key in dict) {
      if (Object.prototype.hasOwnProperty.call(dict, key) && dict[key]) {
        out.push(key);
      }
    }
  }
}

/**
 * Conditionally joins class names and resolves Tailwind CSS class conflicts
 * via `tailwind-merge`.
 */
export function cn(...inputs: ClassValue[]): string {
  const classes: string[] = [];
  for (let i = 0; i < inputs.length; i++) {
    flattenClassValue(inputs[i], classes);
  }
  return twMerge(classes.join(" "));
}
