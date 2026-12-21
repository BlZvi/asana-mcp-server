type SearchOptions = Record<string, unknown> & {
  opt_fields?: string;
  limit?: number;
};

// Both advanced search endpoints use dotted filters. Only the final operator
// is separated, so e.g. created_by_any becomes created_by.any.
export function searchParams(options: SearchOptions): SearchOptions {
  const { custom_fields, custom_type, custom_type_status_option, ...filters } =
    options;
  const params: SearchOptions = {};
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined)
      params[key.replace(/_(any|all|not|before|after)$/, ".$1")] = value;
  }
  if (custom_fields) {
    const fields =
      typeof custom_fields === "string"
        ? JSON.parse(custom_fields)
        : custom_fields;
    for (const [key, value] of Object.entries(fields)) {
      params[`custom_fields.${key}`] = value;
    }
  }
  if (custom_type || custom_type_status_option) {
    if (!custom_type || !custom_type_status_option) {
      throw new Error(
        "Supply both custom_type and custom_type_status_option for task search",
      );
    }
    if (params.resource_subtype && params.resource_subtype !== "custom") {
      throw new Error("Custom status searches require resource_subtype=custom");
    }
    params.resource_subtype = "custom";
    params[`custom_types.${custom_type}.custom_type_status_option.gid`] =
      custom_type_status_option;
  }
  return params;
}
