import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import type { AsanaClientWrapper } from "./asana-client-wrapper.js";
import { logError } from "./lib/logging.js";

async function readWorkspaceResource(
  client: AsanaClientWrapper,
  workspaceGid: string,
  uri: string,
): Promise<ReadResourceResult> {
  const { data: workspaces } = await client.listWorkspaces({
    opt_fields: "name,gid,resource_type,email_domains,is_organization",
  });

  const workspace = workspaces.find((ws: any) => ws.gid === workspaceGid);

  if (!workspace) {
    throw new Error(`Workspace not found: ${workspaceGid}`);
  }

  return {
    contents: [
      {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(
          {
            name: workspace.name,
            id: workspace.gid,
            type: workspace.resource_type,
            is_organization: workspace.is_organization,
            email_domains: workspace.email_domains,
          },
          null,
          2,
        ),
      },
    ],
  };
}

async function readProjectResource(
  client: AsanaClientWrapper,
  projectGid: string,
  uri: string,
): Promise<ReadResourceResult> {
  // Independent reads: issue together. getProjectCustomFieldSettings never
  // throws (it degrades to []), so only sections need a local fallback.
  const [project, sections, customFieldSettings] = await Promise.all([
    client.getProject(projectGid, {
      opt_fields:
        "name,gid,resource_type,created_at,modified_at,archived,privacy_setting,notes,color,default_view,due_on,start_on,workspace,team,current_status_update",
    }),
    client
      .getProjectSections(projectGid, { opt_fields: "name,gid,created_at" })
      .then(({ data }) => data)
      .catch((sectionError) => {
        logError(
          `Error fetching sections for project ${projectGid}`,
          sectionError,
        );
        return [];
      }),
    client.getProjectCustomFieldSettings(projectGid, {
      opt_fields:
        "custom_field.name,custom_field.gid,custom_field.resource_type,custom_field.resource_subtype,custom_field.description,custom_field.enum_options,custom_field.enum_options.gid,custom_field.enum_options.name,custom_field.enum_options.enabled,custom_field.precision,custom_field.format",
    }),
  ]);

  if (!project) {
    throw new Error(`Project not found: ${projectGid}`);
  }

  const customFields = customFieldSettings
    .filter((setting) => setting?.custom_field)
    .map((setting) => {
      const field = setting.custom_field;
      const fieldData: Record<string, unknown> = {
        gid: field.gid ?? null,
        name: field.name ?? null,
        type: field.resource_type ?? null,
        field_type: field.resource_subtype ?? field.type ?? null,
        description: field.description ?? null,
      };
      switch (fieldData.field_type) {
        case "enum":
        case "multi_enum":
          if (Array.isArray(field.enum_options)) {
            fieldData.enum_options = field.enum_options
              .filter((o: { enabled?: boolean }) => o.enabled !== false)
              .map((o: { gid?: string; name?: string }) => ({
                gid: o.gid ?? null,
                name: o.name ?? null,
              }));
          }
          break;
        case "number":
          fieldData.precision = field.precision ?? 0;
          break;
      }
      return fieldData;
    });

  return {
    contents: [
      {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(
          {
            name: project.name ?? null,
            id: project.gid ?? null,
            type: project.resource_type ?? null,
            created_at: project.created_at ?? null,
            modified_at: project.modified_at ?? null,
            archived: project.archived ?? false,
            privacy_setting: project.privacy_setting ?? null,
            public: project.privacy_setting
              ? project.privacy_setting === "public_to_workspace"
              : (project.public ?? false),
            current_status_update: project.current_status_update ?? null,
            notes: project.notes ?? null,
            color: project.color ?? null,
            default_view: project.default_view ?? null,
            due_date: project.due_on ?? project.due_date ?? null,
            due_on: project.due_on ?? null,
            start_on: project.start_on ?? null,
            workspace: project.workspace
              ? {
                  gid: project.workspace.gid ?? null,
                  name: project.workspace.name ?? null,
                }
              : null,
            team: project.team
              ? {
                  gid: project.team.gid ?? null,
                  name: project.team.name ?? null,
                }
              : null,
            sections: sections.map((s: any) => ({
              gid: s.gid ?? null,
              name: s.name ?? null,
              created_at: s.created_at ?? null,
            })),
            custom_fields: customFields,
          },
          null,
          2,
        ),
      },
    ],
  };
}

async function readTaskResource(
  client: AsanaClientWrapper,
  taskGid: string,
  uri: string,
): Promise<ReadResourceResult> {
  // All three reads are independent: one round-trip instead of three.
  const [task, subtasks, comments] = await Promise.all([
    client.getTask(taskGid, {
      opt_fields:
        "name,gid,notes,completed,completed_at,created_at,modified_at,assignee,assignee.name,due_on,due_at,start_on,projects,projects.name,projects.gid,tags,tags.name,tags.gid,parent,parent.name,parent.gid,custom_fields,custom_fields.name,custom_fields.gid,custom_fields.resource_subtype,custom_fields.display_value,custom_fields.enum_value,custom_fields.enum_value.name,resource_type,resource_subtype,custom_type.name,custom_type_status_option.name,has_subtasks_date_mismatch",
    }),
    client
      .getSubtasksForTask(taskGid, {
        opt_fields: "name,gid,completed,assignee,assignee.name,due_on",
      })
      .then(({ data }) => data)
      .catch((subtaskError) => {
        logError(`Error fetching subtasks for task ${taskGid}`, subtaskError);
        return [];
      }),
    client.getRecentTaskComments(taskGid, 10).catch((storyError) => {
      logError(`Error fetching stories for task ${taskGid}`, storyError);
      return [];
    }),
  ]);

  if (!task) {
    throw new Error(`Task not found: ${taskGid}`);
  }

  return {
    contents: [
      {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(
          {
            name: task.name ?? null,
            gid: task.gid ?? null,
            type: task.resource_type ?? null,
            resource_subtype: task.resource_subtype ?? null,
            custom_type: task.custom_type ?? null,
            custom_type_status_option: task.custom_type_status_option ?? null,
            has_subtasks_date_mismatch: task.has_subtasks_date_mismatch ?? null,
            completed: task.completed ?? false,
            completed_at: task.completed_at ?? null,
            created_at: task.created_at ?? null,
            modified_at: task.modified_at ?? null,
            notes: task.notes ?? null,
            assignee: task.assignee
              ? {
                  gid: task.assignee.gid ?? null,
                  name: task.assignee.name ?? null,
                }
              : null,
            due_on: task.due_on ?? null,
            due_at: task.due_at ?? null,
            start_on: task.start_on ?? null,
            parent: task.parent
              ? { gid: task.parent.gid ?? null, name: task.parent.name ?? null }
              : null,
            projects: (task.projects ?? []).map((p: any) => ({
              gid: p.gid ?? null,
              name: p.name ?? null,
            })),
            tags: (task.tags ?? []).map((t: any) => ({
              gid: t.gid ?? null,
              name: t.name ?? null,
            })),
            custom_fields: (task.custom_fields ?? [])
              .filter((f: any) => f.display_value !== null)
              .map((f: any) => ({
                gid: f.gid ?? null,
                name: f.name ?? null,
                type: f.resource_subtype ?? f.type ?? null,
                display_value: f.display_value ?? null,
              })),
            subtasks: subtasks.map((s: any) => ({
              gid: s.gid ?? null,
              name: s.name ?? null,
              completed: s.completed ?? false,
              assignee: s.assignee
                ? { gid: s.assignee.gid ?? null, name: s.assignee.name ?? null }
                : null,
              due_on: s.due_on ?? null,
            })),
            comments: comments.map((c: any) => ({
              gid: c.gid ?? null,
              comment_gid: c.comment_gid ?? null,
              anchor_gid: c.anchor_gid ?? null,
              text: c.text ?? null,
              created_at: c.created_at ?? null,
              created_by: c.created_by
                ? {
                    gid: c.created_by.gid ?? null,
                    name: c.created_by.name ?? null,
                  }
                : null,
            })),
          },
          null,
          2,
        ),
      },
    ],
  };
}

export function registerResources(
  server: McpServer,
  client: AsanaClientWrapper,
): void {
  // Workspaces are listed on demand instead of fetched at startup, so the
  // server answers `initialize` without waiting on the network and a bad
  // token surfaces as a tool error rather than silently missing resources.
  server.registerResource(
    "Asana Workspace",
    new ResourceTemplate("asana://workspace/{workspace_gid}", {
      list: async () => {
        const { data } = await client.listWorkspaces({
          opt_fields: "name,gid",
        });
        return {
          resources: data.map((ws) => ({
            uri: `asana://workspace/${ws.gid}`,
            name: ws.name,
            mimeType: "application/json",
            description: `Asana workspace: ${ws.name}`,
          })),
        };
      },
    }),
    {
      mimeType: "application/json",
      description: "Workspace details: organization flag and email domains",
    },
    async (uri, variables) => {
      const gid = Array.isArray(variables.workspace_gid)
        ? variables.workspace_gid[0]
        : variables.workspace_gid;
      return readWorkspaceResource(client, gid, uri.toString());
    },
  );

  // Register project template
  server.registerResource(
    "Asana Project",
    new ResourceTemplate("asana://project/{project_gid}", { list: undefined }),
    {
      mimeType: "application/json",
      description: "Get details for a specific Asana project by GID",
    },
    async (uri, variables) => {
      const gid = Array.isArray(variables.project_gid)
        ? variables.project_gid[0]
        : variables.project_gid;
      return readProjectResource(client, gid, uri.toString());
    },
  );

  // Register task template
  server.registerResource(
    "Asana Task",
    new ResourceTemplate("asana://task/{task_gid}", { list: undefined }),
    {
      mimeType: "application/json",
      description: "Get details for a specific Asana task by GID",
    },
    async (uri, variables) => {
      const gid = Array.isArray(variables.task_gid)
        ? variables.task_gid[0]
        : variables.task_gid;
      return readTaskResource(client, gid, uri.toString());
    },
  );
}
