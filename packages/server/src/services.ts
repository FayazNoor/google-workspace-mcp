/** Google's nine MCP servers and the permissions each one needs. */

export type Service = "gmail" | "calendar" | "drive" | "docs" | "sheets" | "slides" | "chat" | "tasks" | "people";

interface ServiceInfo {
  host: string;
  read: string[];
  write: string[];
}

export const SERVICES: Record<Service, ServiceInfo> = {
  gmail: { host: "gmailmcp.googleapis.com", read: ["gmail.readonly"], write: ["gmail.modify"] },
  calendar: {
    host: "calendarmcp.googleapis.com",
    read: ["calendar.calendarlist.readonly", "calendar.events.freebusy", "calendar.events.readonly"],
    write: ["calendar.events"],
  },
  drive: { host: "drivemcp.googleapis.com", read: ["drive.readonly"], write: ["drive.file"] },
  docs: { host: "docsmcp.googleapis.com", read: ["documents.readonly"], write: ["documents"] },
  sheets: { host: "sheetsmcp.googleapis.com", read: ["spreadsheets.readonly"], write: ["spreadsheets"] },
  slides: { host: "slidesmcp.googleapis.com", read: ["presentations.readonly"], write: ["presentations"] },
  chat: {
    host: "chatmcp.googleapis.com",
    read: ["chat.spaces.readonly", "chat.memberships.readonly", "chat.messages.readonly"],
    write: ["chat.messages.create", "chat.messages.reactions.create", "chat.spaces.create", "chat.memberships"],
  },
  tasks: { host: "tasksmcp.googleapis.com", read: ["tasks.readonly"], write: ["tasks"] },
  people: { host: "people.googleapis.com", read: ["contacts.readonly", "userinfo.profile"], write: [] },
};

/** What a sign-in asks for by itself. Chat is left out, because personal accounts can hardly use it. */
export const USUAL: Service[] = ["gmail", "calendar", "drive", "docs", "sheets", "slides", "tasks", "people"];

/** Reading all of Drive includes reading these, so the sign-in page can stay shorter. */
const READ_THROUGH_DRIVE: Service[] = ["docs", "sheets", "slides"];

export function scopesFor(read: Service[], write: Service[]): string[] {
  const reading = read.includes("drive") ? read.filter((service) => !READ_THROUGH_DRIVE.includes(service)) : read;
  const names = [
    ...reading.flatMap((service) => SERVICES[service].read),
    ...write.flatMap((service) => SERVICES[service].write),
  ];
  return [...new Set(names)].map((name) => `https://www.googleapis.com/auth/${name}`);
}

/** Google's limited address leaves out what needs its approval form. Contacts have one address only. */
export function serviceUrl(service: Service, forms: boolean): string {
  return `https://${SERVICES[service].host}/mcp/${forms || service === "people" ? "v1" : "v1self"}`;
}
