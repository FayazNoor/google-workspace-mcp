/** The everyday tools: short names and short descriptions for what people ask for most. */

import type { Tool, ToolAnnotations } from "@modelcontextprotocol/client";

export interface ToolSpec {
  name: string;
  title: string;
  description: string;
  inputSchema: Tool["inputSchema"];
  writes: boolean;
  /** What apps use to decide when to ask the user. */
  annotations: ToolAnnotations;
}

export type Input = Record<string, unknown>;

export interface EverydayTool extends Omit<ToolSpec, "annotations"> {
  /** The function of Google behind it. */
  id: string;
  /** Turns the input of the tool into the arguments of Google's function. */
  args(input: Input): Input;
}

type Properties = Record<string, object>;

const text = (description?: string) => ({ type: "string", ...(description && { description }) });
const texts = (description: string) => ({ type: "array", items: { type: "string" }, description });
const limit = (usual: number) => ({ type: "integer", minimum: 1, maximum: 50, default: usual });
const TIME = "Local time without offset, e.g. 2027-01-04T10:00:00";
const ZONE = text("Only if the user names one, e.g. America/New_York");
const people = (emails?: unknown) => (emails as string[] | undefined)?.map((email) => ({ email }));

/** Every tool that works with an account takes its name. */
export function inputSchema(properties: Properties, required: string[] = []): Tool["inputSchema"] {
  return {
    type: "object",
    properties: { ...properties, account: text("Account name, if there are several") },
    required,
    additionalProperties: false,
  } as Tool["inputSchema"];
}

const EMAIL: Properties = {
  to: texts("Email addresses"),
  subject: text(),
  body: text("Plain text"),
  cc: texts("Email addresses"),
  bcc: texts("Email addresses"),
  reply_to: text("ID of the message to reply to"),
};
const emailArgs = ({ to, subject, body, cc, bcc, reply_to }: Input): Input => ({
  to,
  subject,
  body,
  cc,
  bcc,
  replyToMessageId: reply_to,
});

export const EVERYDAY: EverydayTool[] = [
  {
    name: "gmail_search",
    title: "Search email",
    description: "Search email threads with Gmail's search words, e.g. from:sara is:unread newer_than:7d. Returns their IDs.",
    inputSchema: inputSchema({ query: text(), limit: limit(10) }, ["query"]),
    writes: false,
    id: "gmail.search_threads",
    args: ({ query, limit = 10 }) => ({ query, pageSize: limit }),
  },
  {
    name: "gmail_read",
    title: "Read an email thread",
    description: "Read all messages of an email thread. Attachments are listed by name only.",
    inputSchema: inputSchema({ thread_id: text() }, ["thread_id"]),
    writes: false,
    id: "gmail.get_thread",
    args: ({ thread_id }) => ({ threadId: thread_id, messageFormat: "PLAIN_TEXT" }),
  },
  {
    name: "gmail_draft",
    title: "Save a draft",
    description: "Save an email as a draft in Gmail. Nothing is sent.",
    inputSchema: inputSchema(EMAIL, ["to", "subject", "body"]),
    writes: true,
    id: "gmail.create_draft",
    args: emailArgs,
  },
  {
    name: "gmail_send",
    title: "Send an email",
    description: "Send an email. Google asks the user for approval first.",
    inputSchema: inputSchema(EMAIL, ["to", "subject", "body"]),
    writes: true,
    id: "gmail.send_message",
    args: emailArgs,
  },
  {
    name: "calendar_events",
    title: "List events",
    description: "List calendar events, by default of the next 7 days. Can search for words, guests and places.",
    inputSchema: inputSchema({ from: text(TIME), to: text(TIME), time_zone: ZONE, text: text("Words to find"), limit: limit(20) }),
    writes: false,
    id: "calendar.list_events",
    args: ({ from, to, time_zone, text, limit = 20 }) => ({
      startTime: from,
      endTime: to,
      timeZone: time_zone,
      fullText: text,
      pageSize: limit,
      orderBy: "startTime",
    }),
  },
  {
    name: "calendar_find_time",
    title: "Find a free time",
    description: "Find times when all these people are free.",
    inputSchema: inputSchema(
      { with: texts("Email addresses"), from: text(TIME), to: text(TIME), time_zone: ZONE, minutes: { type: "integer", default: 30 } },
      ["with", "from", "to"],
    ),
    writes: false,
    id: "calendar.suggest_time",
    args: ({ with: emails, from, to, time_zone, minutes = 30 }) => ({
      attendeeEmails: emails,
      startTime: from,
      endTime: to,
      timeZone: time_zone,
      durationMinutes: minutes,
    }),
  },
  {
    name: "calendar_create",
    title: "Create an event",
    description: "Create a calendar event. Guests get an invitation by email.",
    inputSchema: inputSchema(
      {
        title: text(),
        start: text(TIME),
        end: text(TIME),
        time_zone: ZONE,
        guests: texts("Email addresses"),
        place: text(),
        notes: text(),
        all_day: { type: "boolean", description: "Whole days. The end is the day after the last one" },
      },
      ["title", "start", "end"],
    ),
    writes: true,
    id: "calendar.create_event",
    args: ({ title, start, end, time_zone, guests, place, notes, all_day }) => ({
      summary: title,
      startTime: start,
      endTime: end,
      timeZone: time_zone,
      attendees: people(guests),
      location: place,
      description: notes,
      allDay: all_day,
    }),
  },
  {
    name: "calendar_update",
    title: "Change an event",
    description: "Change a calendar event or its guests. Leave out what stays the same.",
    inputSchema: inputSchema(
      {
        event_id: text(),
        title: text(),
        start: text(TIME),
        end: text(TIME),
        time_zone: ZONE,
        add_guests: texts("Email addresses"),
        remove_guests: texts("Email addresses"),
        place: text(),
        notes: text(),
      },
      ["event_id"],
    ),
    writes: true,
    id: "calendar.update_event",
    args: ({ event_id, title, start, end, time_zone, add_guests, remove_guests, place, notes }) => ({
      eventId: event_id,
      summary: title,
      startTime: start,
      endTime: end,
      timeZone: time_zone,
      addedAttendees: people(add_guests),
      removedAttendeeEmails: remove_guests,
      location: place,
      description: notes,
    }),
  },
  {
    name: "drive_search",
    title: "Find files",
    description: "Find files in Google Drive by words in their name or text. Returns their IDs.",
    inputSchema: inputSchema({ words: text(), limit: limit(10) }, ["words"]),
    writes: false,
    id: "drive.search_files",
    args: ({ words, limit = 10 }) => ({
      query: `fullText contains '${String(words).replace(/[\\']/g, "\\$&")}'`,
      pageSize: limit,
    }),
  },
  {
    name: "drive_read",
    title: "Read a file",
    description: "Read a file from Google Drive as text, e.g. a document, a table, slides or a PDF.",
    inputSchema: inputSchema({ file_id: text() }, ["file_id"]),
    writes: false,
    id: "drive.read_file_content",
    args: ({ file_id }) => ({ fileId: file_id }),
  },
  {
    name: "drive_create",
    title: "Create a document",
    description: "Create a Google Doc from text.",
    inputSchema: inputSchema({ title: text(), text: text(), folder_id: text() }, ["title", "text"]),
    writes: true,
    id: "drive.create_file",
    args: ({ title, text, folder_id }) => ({
      title,
      textContent: text,
      contentMimeType: "text/plain",
      parentId: folder_id,
    }),
  },
  {
    name: "sheets_read",
    title: "Read cells",
    description: "Read cells of a Google Sheet.",
    inputSchema: inputSchema({ file_id: text(), range: text("e.g. Sheet1!A1:D20") }, ["file_id", "range"]),
    writes: false,
    id: "sheets.get_values",
    args: ({ file_id, range }) => ({ spreadsheetId: file_id, range }),
  },
  {
    name: "sheets_write",
    title: "Write cells",
    description: "Write rows into a Google Sheet. Replaces what is in these cells.",
    inputSchema: inputSchema(
      {
        file_id: text(),
        range: text("Where the rows start, e.g. Sheet1!A1"),
        rows: { type: "array", items: { type: "array", items: { type: ["string", "number", "boolean", "null"] } } },
      },
      ["file_id", "range", "rows"],
    ),
    writes: true,
    id: "sheets.update_values",
    args: ({ file_id, range, rows }) => ({ spreadsheetId: file_id, range, values: rows }),
  },
  {
    name: "tasks_list",
    title: "List tasks",
    description: "List the user's tasks and reminders, from all lists or from one.",
    inputSchema: inputSchema({ list_id: text() }),
    writes: false,
    id: "tasks.list_tasks",
    args: ({ list_id }) => (list_id === undefined ? {} : { filter: { taskListId: list_id } }),
  },
  {
    name: "tasks_add",
    title: "Add a task",
    description: "Add a task or a reminder to the user's Google Tasks.",
    inputSchema: inputSchema({ title: text(), notes: text(), date: text("e.g. 2027-01-04"), list_id: text() }, ["title"]),
    writes: true,
    id: "tasks.create_task",
    args: ({ title, notes, date, list_id }) => ({
      title,
      description: notes,
      scheduledDate: date,
      // Without a zone Google reads the date in UTC.
      timeZone: date && Intl.DateTimeFormat().resolvedOptions().timeZone,
      taskListId: list_id,
    }),
  },
  {
    name: "contacts_search",
    title: "Find a contact",
    description: "Find people in the user's contacts by name, email address or phone number.",
    inputSchema: inputSchema({ query: text(), limit: limit(10) }, ["query"]),
    writes: false,
    id: "people.search_contacts",
    args: ({ query, limit = 10 }) => ({ query, maxResults: limit }),
  },
];

/** What an agent should not have to ask for. Without this, an empty presentation comes with 110,000 characters of layouts. */
export const LEFT_OUT: Record<string, Input> = {
  "slides.read_presentation": { fields: "presentationId,title,pageSize,locale,slides" },
};
