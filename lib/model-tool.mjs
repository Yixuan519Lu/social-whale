export const string = (maxLength, description) => ({ type: 'string', minLength: 1, maxLength, description })
export function tool(name, description, properties = {}) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } } }
}
