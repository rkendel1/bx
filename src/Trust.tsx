import { useCallback, useEffect, useState } from "react";
import { AccountSettings, InvitationsPanel, MembersPanel, TenantSwitcher, useFeltKit, useQuery, useTenant } from "@feltdb/feltkit/react";
import { MetadataList } from "@stack-ui/react";
import { api } from "../feltkit/_generated/api";
import { bridge } from "./browser";
import { Act } from "./ui";

export function Trust({ canPublish, canManage }: { canPublish: boolean; canManage: boolean }) {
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
          : <p className="muted">Not connected.</p>}
        <EveAdmission connected={Boolean(connection)} may={canManage} /></section>
      <section className="stack"><h2>Workspace</h2><div><TenantSwitcher /></div>{canPublish && <><MembersPanel /><InvitationsPanel /></>}</section>
      <section className="stack"><h2>You</h2><AccountSettings /></section>
    </div>
  );
}

/** Org EVE's connector can do nothing here until an owner admits it, whatever the operator configured. */
function EveAdmission({ connected, may }: { connected: boolean; may: boolean }) {
  const client = useFeltKit(), tenant = useTenant(), [admitted, set] = useState<boolean | null>(null);
  const load = () => void client.members().then((m: any[]) => set(m.some((x) => x.principalId === EVE)), () => set(null));
  useEffect(load, [client]);
  if (!may) return connected ? null : <p className="small muted">An owner of this workspace can connect it.</p>;
  if (admitted === null) return null;
  return admitted
    ? <div className="stack tight">{!connected && <p className="small muted">This workspace admits Org EVE. The operator of this Everywhere now sets the connection, for workspace <code>{tenant.current?.id}</code>. This can take a minute to show.</p>}
      <div><Act label="Stop letting Org EVE in" run={async () => { await client.removeMember(EVE); load(); }} /></div></div>
    : <div className="stack"><p className="small muted">People here can then ask it about an application. It sees only what they share with a question.</p><div><Act label="Let Org EVE answer here" run={async () => { await client.addMember(EVE, "eve"); load(); }} /></div></div>;
}
const EVE = "component:eve";
