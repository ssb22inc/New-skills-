/* Test copy of ops/product-supabase-mock.js: the same empty signed-in account, plus a
   session token so the tutor request carries the sign-in header the server door checks. */
/* The screenshot harness renders the real app with no network. A missing
   session is a failed read (the app must not invent an empty account), so
   this fixture signs in as an empty account: the progress read succeeds
   and returns no row. That is the same screen a brand-new student sees. */
const offline = { data: null, error: new Error("product screenshot offline fixture") };
const emptyAccount = { data: null, error: null };
const emptyPage = { data: [], error: null };

function chain(result) {
  const api = new Proxy({}, {
    get(_target, property) {
      if (property === "then") return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      if (property === "maybeSingle" || property === "single") return async () => result;
      if (property === "upsert" || property === "insert" || property === "update") return () => chain({ data: [{ revision: 1 }], error: null });
      if (property === "abortSignal" || property === "select") return () => api;
      return () => api;
    },
  });
  return api;
}

export const supabase = {
  auth: {
    getSession: async () => ({
      data: { session: { access_token: "test-token", user: { id: "student-1", created_at: "2020-01-01T00:00:00.000Z" } } },
      error: null,
    }),
    onAuthStateChange() {
      return { data: { subscription: { unsubscribe() {} } } };
    },
    signOut: async () => ({ error: null }),
  },
  from(table) {
    if (table === "progress") return chain(emptyAccount);
    if (table === "questions" || table === "flashcards" || table === "case_studies") return chain(emptyPage);
    return chain(offline);
  },
};
