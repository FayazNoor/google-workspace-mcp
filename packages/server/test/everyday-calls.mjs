const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** What each everyday tool has to send to Google: tool, input, function, arguments. */
export const TABLE = [
  ["gmail_search", { query: "is:unread" }, "gmail.search_threads", { query: "is:unread", pageSize: 10 }],
  ["gmail_read", { thread_id: "t1" }, "gmail.get_thread", { threadId: "t1", messageFormat: "PLAIN_TEXT" }],
  [
    "gmail_draft",
    { to: ["a@x.com"], subject: "Hi", body: "Text", cc: ["b@x.com"], reply_to: "m1" },
    "gmail.create_draft",
    { to: ["a@x.com"], subject: "Hi", body: "Text", cc: ["b@x.com"], replyToMessageId: "m1" },
  ],
  [
    "calendar_events",
    { from: "2027-01-04T00:00:00", to: "2027-01-05T00:00:00", text: "sync", limit: 5, time_zone: "America/New_York" },
    "calendar.list_events",
    { startTime: "2027-01-04T00:00:00", endTime: "2027-01-05T00:00:00", fullText: "sync", pageSize: 5, orderBy: "startTime", timeZone: "America/New_York" },
  ],
  [
    "calendar_find_time",
    { with: ["a@x.com"], from: "2027-01-04T09:00:00", to: "2027-01-04T17:00:00", time_zone: "America/New_York" },
    "calendar.suggest_time",
    { attendeeEmails: ["a@x.com"], startTime: "2027-01-04T09:00:00", endTime: "2027-01-04T17:00:00", durationMinutes: 30, timeZone: "America/New_York" },
  ],
  [
    "calendar_create",
    { title: "Sync", start: "2027-01-04T10:00:00", end: "2027-01-04T11:00:00", time_zone: "America/New_York", guests: ["a@x.com"], place: "Room 1", notes: "N" },
    "calendar.create_event",
    {
      summary: "Sync",
      startTime: "2027-01-04T10:00:00",
      endTime: "2027-01-04T11:00:00",
      timeZone: "America/New_York",
      attendees: [{ email: "a@x.com" }],
      location: "Room 1",
      description: "N",
    },
  ],
  [
    "calendar_update",
    { event_id: "e1", title: "New", time_zone: "America/New_York", add_guests: ["a@x.com"], remove_guests: ["b@x.com"] },
    "calendar.update_event",
    { eventId: "e1", summary: "New", timeZone: "America/New_York", addedAttendees: [{ email: "a@x.com" }], removedAttendeeEmails: ["b@x.com"] },
  ],
  ["drive_search", { words: "Sara's plan \\ 2027" }, "drive.search_files", { query: "fullText contains 'Sara\\'s plan \\\\ 2027'", pageSize: 10 }],
  ["drive_read", { file_id: "f1" }, "drive.read_file_content", { fileId: "f1" }],
  [
    "drive_create",
    { title: "Notes", text: "Hello", folder_id: "d1" },
    "drive.create_file",
    { title: "Notes", textContent: "Hello", contentMimeType: "text/plain", parentId: "d1" },
  ],
  ["sheets_read", { file_id: "s1", range: "A1:B2" }, "sheets.get_values", { spreadsheetId: "s1", range: "A1:B2" }],
  [
    "sheets_write",
    { file_id: "s1", range: "A1", rows: [["a", 1, true]] },
    "sheets.update_values",
    { spreadsheetId: "s1", range: "A1", values: [["a", 1, true]] },
  ],
  ["tasks_list", {}, "tasks.list_tasks", {}],
  ["tasks_list", { list_id: "l1" }, "tasks.list_tasks", { filter: { taskListId: "l1" } }],
  [
    "tasks_add",
    { title: "Call Sara", notes: "N", date: "2027-01-04", list_id: "l1" },
    "tasks.create_task",
    { title: "Call Sara", description: "N", scheduledDate: "2027-01-04", timeZone: HERE, taskListId: "l1" },
  ],
  ["tasks_add", { title: "Call Omar" }, "tasks.create_task", { title: "Call Omar" }],
  ["contacts_search", { query: "Sara", limit: 3 }, "people.search_contacts", { query: "Sara", maxResults: 3 }],
];
