import { useCallback, useEffect, useState } from "react";
import { AccountSettings, InvitationsPanel, MembersPanel, TenantSwitcher, useQuery } from "@feltdb/feltkit/react";
import { MetadataList } from "@stack-ui/react";
import { api } from "../feltkit/_generated/api";
import { bridge } from "./browser";
import { Act } from "./ui";

export function Trust({ canPublish }: { canPublish: boolean }) {
  const [sites, setSites] = useState<string[] | null>(null), connection = useQuery(api.asks.connection);
  const load = useCallback(() => { void bridge?.sites().then(setSites); }, []);
  useEffect(() => { load(); return bridge?.onChange(load); }, [load]);
  return (
    <div className="stack">
      {bridge && <section className="stack"><h2>Applications this browser may read</h2>
        {sites?.length ? <ul className="list">{sites.map((s) => <li key={s} className="row between"><span>{s.replace(/^https?:\/\/|\/\*$/g, "")}</span><Act label="Revoke" run={async () => { await bridge!.remove(s); await bridge!.syncObserver(); load(); }} /></li>)}</ul> : <p className="muted">None. Nothing is read from any site until you allow it.</p>}</section>}
      <section className="stack"><h2>What happens with your data</h2>
        <MetadataList items={[
          { label: "While this panel is open", value: "It reads the structure of pages you allowed and of the requests they make: names and types, never values." },
          { label: "Never", value: "Passwords, cookies, tokens, sign-in pages, and sites you did not allow." },
          { label: "When you run something", value: "It runs in this browser, as you. The result is kept in your workspace for a day." },
          { label: "Changes", value: "Each one waits for you to approve exactly what will be sent." },
          { label: "Text on pages", value: "Is treated as data. Nothing written on a page can start or approve anything." },
        ]} /></section>
      <section className="stack"><h2>Org EVE</h2>
        {connection ? <MetadataList items={[{ label: "Connected to", value: new URL(connection.address).host }, { label: "It sees", value: "What you share with a question, and results of what it runs for that question, for at most an hour" }, { label: "It may use", value: "Operations marked Available" }, { label: "It cannot", value: "Approve a change, or see other people’s questions" }]} />
          : <p className="muted">Not connected. An operator of this Everywhere sets the connection an Org EVE administrator issues; see the documentation.</p>}</section>
      <section className="stack"><h2>Workspace</h2><div><TenantSwitcher /></div>{canPublish && <><MembersPanel /><InvitationsPanel /></>}</section>
      <section className="stack"><h2>You</h2><AccountSettings /></section>
    </div>
  );
}
