// Injected into the served board: the window.claude.use("db" | "user") interface the template was
// written against (Claude Artifacts), backed by the Worker's /b/<id>/api/ routes.
(() => {
	const api = async (p, method = "GET", body) => {
		const r = await fetch(`api/${p}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
		if (!r.ok) throw Object.assign(new Error(`board service: ${r.status}`), { code: "unavailable" });
		return r.json();
	};
	const listeners = {};
	const emit = async (name) => {
		let docs;
		try {
			docs = await api(name);
		} catch (e) {
			for (const l of listeners[name] ?? []) l.fail?.(e);
			return;
		}
		const snap = { docs: docs.map(({ id, data }) => ({ id, data: () => data })), metadata: { fromCache: false } };
		for (const l of listeners[name] ?? []) l.next(snap);
	};
	// Writes resolve only after the listeners have the new state: the board reads it right away
	// (a decision moves on to the next card only once it is recorded).
	const coll = (name) => ({
		// The server always returns documents ordered by `at`, the only order the board asks for.
		orderBy: () => coll(name),
		doc: (id) => ({
			set: async (d) => { await api(`${name}/${encodeURIComponent(id)}`, "PUT", d); await emit(name); },
			delete: async () => { await api(`${name}/${encodeURIComponent(id)}`, "DELETE"); await emit(name); },
		}),
		add: async (d) => { const r = await api(name, "POST", d); await emit(name); return r; },
		onSnapshot: (next, fail) => { (listeners[name] ??= []).push({ next, fail }); emit(name); return () => {}; },
	});
	// One local voter: the board's owner.
	const me = "owner";
	const user = {
		id: async () => me,
		can: async () => true,
		canEdit: async () => true,
		me: async () => ({ id: me, color: "" }),
		profiles: async (ids) => Object.fromEntries([].concat(ids).map((id) => [id, { id, name: "You", avatarUrl: "", color: "" }])),
	};
	window.claude = { use: async (n) => (n === "db" ? { collection: coll } : n === "user" ? user : null) };
})();
