// node api.js <role> <METHOD> <path> [jsonBody]
const EMAIL = { admin: "admin.demo@menro.example", staff: "staff.demo@menro.example", juan: "juan.demo@menro.example", liza: "liza.demo@menro.example", mark: "mark.demo@menro.example" };
(async () => {
  const [role, method, p, body] = process.argv.slice(2);
  const r = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL[role], password: "Demo-Only!2026", returnSecureToken: true }) });
  const token = (await r.json()).idToken;
  const res = await fetch("http://127.0.0.1:5000/api" + p, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body });
  console.log(res.status, (await res.text()).slice(0, Number(process.env.LEN || 1500)));
})();
