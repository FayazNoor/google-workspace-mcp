/** A stand-in for Google. Its `fetch` answers what the program would ask Google, and keeps every request. */
export function fakeGoogle() {
  let count = 0;
  const google = {
    requests: [],
    /** Set one of these to change how Google answers. */
    tokenAnswer: undefined,
    offline: false,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const form = Object.fromEntries(new URLSearchParams(await request.text()));
      google.requests.push({ url: url.origin + url.pathname, form });
      if (google.offline) throw new TypeError("fetch failed");
      if (url.href === "https://oauth2.googleapis.com/revoke") return new Response("{}");
      if (url.href === "https://oauth2.googleapis.com/token") {
        if (google.tokenAnswer) return Response.json(google.tokenAnswer.body, { status: google.tokenAnswer.status });
        const answer = { access_token: `access-${++count}`, expires_in: 3599, token_type: "Bearer" };
        return Response.json(form.grant_type === "authorization_code" ? { ...answer, refresh_token: "refresh-1" } : answer);
      }
      throw new Error(`The program asked an address it should not know: ${url.href}`);
    },
  };
  return google;
}
