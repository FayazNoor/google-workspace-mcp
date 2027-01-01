/**
 * Calendar tool definitions.
 * 5 tools: list_events, create_event, update_event, delete_event, find_next_meeting
 */

import type { ResolvedWorkspaceConfig } from "../../config/schema.js";
import { createAuthService } from "../../auth/google-auth.js";
import { type CalendarClient, createCalendarClient } from "./client.js";
import {
  textResult,
  errorResult,
  formatEventDetails,
  formatEventList,
  type ToolResult,
} from "../../shared/formatting.js";
import { askPerson, shorten } from "../../shared/approval.js";
import { ReadOnlyModeError } from "../../shared/errors.js";
import { normalizeGoogleError } from "../../shared/google-error.js";

interface ToolDefinition {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
  ) => Promise<ToolResult>;
}

async function getCalendarClient(config: ResolvedWorkspaceConfig) {
  const auth = createAuthService(config);
  const oauth = await auth.createAuthenticatedClient();
  return createCalendarClient(oauth);
}

/** A person cannot judge an ID, so the prompt names the event if Google answers in time. */
export async function nameEvent(
  getClient: () => Promise<CalendarClient>,
  calendarId: string,
  eventId: string,
): Promise<string> {
  try {
    const event = await (await getClient()).getEvent(calendarId, eventId);
    return `"${shorten(event.summary ?? "(no title)")}" (${event.start})`;
  } catch {
    return `the event with the ID ${shorten(eventId)}`;
  }
}

/** Returns nothing for tools that only read. */
export async function approveCalendarChange(
  toolName: string,
  params: Record<string, unknown>,
  config: ResolvedWorkspaceConfig,
) {
  const named = () =>
    nameEvent(() => getCalendarClient(config), config.services.calendar.defaultCalendarId, String(params.eventId));

  switch (toolName) {
    case "google_calendar_create_event":
      return askPerson({
        title: "Create calendar event",
        action: `"${shorten(params.summary)}" from ${shorten(params.start)} to ${shorten(params.end ?? params.start)}.`,
        people: { list: ((params.attendees as string[] | undefined) ?? []).map(String), noun: "guest" },
        details: [params.location && `Place: ${params.location}.`, params.description].filter(Boolean).join(" "),
      });
    case "google_calendar_update_event": {
      const changes = [
        ["title", params.summary],
        ["start", params.start],
        ["end", params.end],
        ["place", params.location],
      ].flatMap(([name, value]) => (value ? [`${name}: ${shorten(value)}`] : []));
      return askPerson({
        title: "Change calendar event",
        action: `Change ${await named()}. ${changes.join(", ")}`,
        details: params.description ? `description: ${params.description}` : "",
      });
    }
    case "google_calendar_delete_event":
      return askPerson({ title: "Delete calendar event", action: `Delete ${await named()}. This cannot be undone.` });
  }
}

export function buildCalendarTools(
  config: ResolvedWorkspaceConfig,
): ToolDefinition[] {
  const calConfig = config.services.calendar;

  return [
    {
      name: "google_calendar_list_events",
      label: "List Calendar Events",
      description:
        "List upcoming Google Calendar events within a time window. Defaults to the next 7 days.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          calendarId: {
            type: "string",
            description:
              "Calendar ID to query. Defaults to 'primary'.",
          },
          windowDays: {
            type: "integer",
            minimum: 1,
            maximum: 90,
            description:
              "Number of days from now to look ahead. Defaults to plugin config value.",
          },
          maxResults: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            default: 25,
            description: "Maximum events to return.",
          },
        },
      },
      execute: async (_id, params) => {
        try {
          const client = await getCalendarClient(config);
          const calId = (params.calendarId as string) ?? calConfig.defaultCalendarId;
          const days = (params.windowDays as number) ?? calConfig.upcomingWindowDays;
          const maxResults = (params.maxResults as number) ?? 25;

          const now = new Date();
          const end = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

          const events = await client.listEvents(
            calId,
            now.toISOString(),
            end.toISOString(),
            maxResults,
          );
          return textResult(
            `**Upcoming events (next ${days} days):**\n\n${formatEventList(events)}`,
          );
        } catch (error) {
          return errorResult(normalizeGoogleError(error, "Calendar", "list events"));
        }
      },
    },

    {
      name: "google_calendar_create_event",
      label: "Create Calendar Event",
      description:
        "Create a new Google Calendar event. OpenClaw asks the user for approval. Blocked in read-only mode.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["summary", "start"],
        properties: {
          summary: {
            type: "string",
            description: "Event title.",
          },
          start: {
            type: "string",
            description:
              "Start time as ISO 8601 datetime (e.g., '2026-04-15T10:00:00-04:00') or date for all-day events (e.g., '2026-04-15').",
          },
          end: {
            type: "string",
            description:
              "End time as ISO 8601 datetime or date. Defaults to start if omitted.",
          },
          timeZone: {
            type: "string",
            description:
              "IANA time zone (e.g., 'America/New_York'). Uses calendar default if omitted.",
          },
          location: {
            type: "string",
            description: "Event location.",
          },
          description: {
            type: "string",
            description: "Event description.",
          },
          attendees: {
            type: "array",
            items: { type: "string" },
            description: "List of attendee email addresses.",
          },
        },
      },
      execute: async (_id, params) => {
        if (calConfig.readOnly) {
          return errorResult(new ReadOnlyModeError("calendar", "create event"));
        }

        const summary = params.summary as string;
        const startStr = params.start as string;
        const endStr = params.end as string | undefined;
        const timeZone = (params.timeZone as string | undefined) ?? calConfig.defaultTimeZone;

        try {
          const client = await getCalendarClient(config);
          const calId = calConfig.defaultCalendarId;

          const isAllDay = /^\d{4}-\d{2}-\d{2}$/.test(startStr);
          const start = isAllDay
            ? { date: startStr }
            : { dateTime: startStr, timeZone };
          const end = endStr
            ? isAllDay
              ? { date: endStr }
              : { dateTime: endStr, timeZone }
            : undefined;

          const event = await client.createEvent(calId, {
            summary,
            start,
            end,
            location: params.location as string | undefined,
            description: params.description as string | undefined,
            attendees: params.attendees as string[] | undefined,
          });

          return textResult(
            `**Event created successfully!**\n\n${formatEventDetails(event)}`,
          );
        } catch (error) {
          return errorResult(normalizeGoogleError(error, "Calendar", "create event"));
        }
      },
    },

    {
      name: "google_calendar_update_event",
      label: "Update Calendar Event",
      description:
        "Update an existing Google Calendar event. OpenClaw asks the user for approval. Blocked in read-only mode.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["eventId"],
        properties: {
          eventId: {
            type: "string",
            description: "The event ID to update.",
          },
          summary: {
            type: "string",
            description: "New event title.",
          },
          start: {
            type: "string",
            description: "New start time (ISO 8601 datetime or date).",
          },
          end: {
            type: "string",
            description: "New end time (ISO 8601 datetime or date).",
          },
          timeZone: {
            type: "string",
            description: "IANA time zone for the new times.",
          },
          location: {
            type: "string",
            description: "New event location.",
          },
          description: {
            type: "string",
            description: "New event description.",
          },
        },
      },
      execute: async (_id, params) => {
        if (calConfig.readOnly) {
          return errorResult(new ReadOnlyModeError("calendar", "update event"));
        }

        try {
          const client = await getCalendarClient(config);
          const calId = calConfig.defaultCalendarId;
          const timeZone = (params.timeZone as string | undefined) ?? calConfig.defaultTimeZone;

          const updateParams: {
            eventId: string;
            summary?: string;
            start?: { dateTime?: string; date?: string; timeZone?: string };
            end?: { dateTime?: string; date?: string; timeZone?: string };
            location?: string;
            description?: string;
          } = { eventId: params.eventId as string };

          if (params.summary) updateParams.summary = params.summary as string;
          if (params.location) updateParams.location = params.location as string;
          if (params.description) updateParams.description = params.description as string;

          if (params.start) {
            const s = params.start as string;
            updateParams.start = /^\d{4}-\d{2}-\d{2}$/.test(s)
              ? { date: s }
              : { dateTime: s, timeZone };
          }
          if (params.end) {
            const e = params.end as string;
            updateParams.end = /^\d{4}-\d{2}-\d{2}$/.test(e)
              ? { date: e }
              : { dateTime: e, timeZone };
          }

          const event = await client.updateEvent(calId, updateParams);
          return textResult(
            `**Event updated successfully!**\n\n${formatEventDetails(event)}`,
          );
        } catch (error) {
          return errorResult(normalizeGoogleError(error, "Calendar", "update event"));
        }
      },
    },

    {
      name: "google_calendar_delete_event",
      label: "Delete Calendar Event",
      description:
        "Delete a Google Calendar event. OpenClaw asks the user for approval. Blocked in read-only mode.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["eventId"],
        properties: {
          eventId: {
            type: "string",
            description: "The event ID to delete.",
          },
        },
      },
      execute: async (_id, params) => {
        if (calConfig.readOnly) {
          return errorResult(new ReadOnlyModeError("calendar", "delete event"));
        }

        try {
          const client = await getCalendarClient(config);
          const calId = calConfig.defaultCalendarId;
          await client.deleteEvent(calId, params.eventId as string);
          return textResult(`Event ${params.eventId as string} deleted successfully.`);
        } catch (error) {
          return errorResult(normalizeGoogleError(error, "Calendar", "delete event"));
        }
      },
    },

    {
      name: "google_calendar_find_next_meeting",
      label: "Find Next Meeting",
      description:
        "Find the next upcoming meeting on the Google Calendar for today.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          calendarId: {
            type: "string",
            description: "Calendar ID. Defaults to 'primary'.",
          },
        },
      },
      execute: async (_id, params) => {
        try {
          const client = await getCalendarClient(config);
          const calId = (params.calendarId as string) ?? calConfig.defaultCalendarId;
          const event = await client.findNextMeeting(calId);

          if (!event) {
            return textResult("No more meetings scheduled for today.");
          }

          return textResult(
            `**Next meeting:**\n\n${formatEventDetails(event)}`,
          );
        } catch (error) {
          return errorResult(normalizeGoogleError(error, "Calendar", "find next meeting"));
        }
      },
    },
  ];
}
