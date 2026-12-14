import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EyeOff, Loader2, Search } from "lucide-react";
import {
  findCompanyAddress,
  listMaskedAddresses,
  maskCompanyAddress,
  unmaskCompanyAddress,
} from "@/lib/address-suppressions.functions";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_authenticated/admin/addresses")({
  head: () => ({
    meta: [
      { title: "Hidden addresses — Admin" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: AdminAddressesPage,
});

type Company = Awaited<ReturnType<typeof findCompanyAddress>>;

function AdminAddressesPage() {
  const list = useServerFn(listMaskedAddresses);
  const find = useServerFn(findCompanyAddress);
  const mask = useServerFn(maskCompanyAddress);
  const unmask = useServerFn(unmaskCompanyAddress);
  const qc = useQueryClient();

  const [ref, setRef] = useState("");
  const [found, setFound] = useState<Company | undefined>(undefined);
  const [publicAddress, setPublicAddress] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const query = useQuery({ queryKey: ["admin", "addresses"], queryFn: () => list() });
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin", "addresses"] });

  const findM = useMutation({
    mutationFn: () => find({ data: { ref } }),
    onSuccess: (c) => {
      setErr(null);
      setMsg(null);
      setFound(c);
      setPublicAddress(c?.override ?? c?.suggestedCity ?? "");
      if (!c) setErr("No company found for that number.");
    },
    onError: (e: Error) => setErr(e.message),
  });
  const maskM = useMutation({
    mutationFn: (v: { slug: string; publicAddress: string }) => mask({ data: v }),
    onSuccess: () => {
      setMsg(`Address hidden. The public listing now shows "${publicAddress}".`);
      setFound(undefined);
      setRef("");
      void refresh();
    },
    onError: (e: Error) => setErr(e.message),
  });
  const unmaskM = useMutation({
    mutationFn: (slug: string) => unmask({ data: { slug } }),
    onSuccess: () => {
      setMsg("Address shown again. Street details return with the next monthly registry import.");
      void refresh();
    },
    onError: (e: Error) => setErr(e.message),
  });

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Hidden addresses</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Hide the street, building and house number of a company's registered office on our public listing and keep
          only the city. The official Registrar record is not changed, and monthly imports keep the address hidden.
        </p>
      </div>

      <form
        className="space-y-4 rounded-lg border p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (ref.trim()) findM.mutate();
        }}
      >
        <label className="block text-sm font-medium" htmlFor="company-ref">Company number</label>
        <div className="flex gap-2">
          <input
            id="company-ref"
            className="w-full max-w-xs rounded-md border px-3 py-2 text-sm"
            placeholder="e.g. HE486942"
            value={ref}
            onChange={(e) => setRef(e.target.value)}
          />
          <Button type="submit" disabled={findM.isPending}>
            {findM.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Find
          </Button>
        </div>

        {found && (
          <div className="space-y-3 rounded-md bg-muted/40 p-4 text-sm">
            <div className="font-medium">{found.name} · {found.officialNo}</div>
            <div className="text-muted-foreground">Current listing: {found.address ?? "—"}</div>
            <label className="block font-medium" htmlFor="public-address">Show publicly as</label>
            <input
              id="public-address"
              className="w-full max-w-md rounded-md border px-3 py-2"
              value={publicAddress}
              onChange={(e) => setPublicAddress(e.target.value)}
            />
            <Button
              type="button"
              disabled={!publicAddress.trim() || maskM.isPending}
              onClick={() => maskM.mutate({ slug: found.slug, publicAddress })}
            >
              <EyeOff className="h-4 w-4" /> Hide address
            </Button>
          </div>
        )}
        {msg && <p className="text-sm text-emerald-700">{msg}</p>}
        {err && <p className="text-sm text-destructive">{err}</p>}
      </form>

      <div className="rounded-lg border">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 text-left">
            <tr><th className="p-3">Company</th><th className="p-3">Shown publicly as</th><th className="p-3" /></tr>
          </thead>
          <tbody>
            {query.isLoading && <tr><td className="p-3" colSpan={3}>Loading…</td></tr>}
            {query.data?.length === 0 && <tr><td className="p-3" colSpan={3}>No hidden addresses.</td></tr>}
            {query.data?.map((c) => (
              <tr key={c.slug} className="border-t">
                <td className="p-3">{c.name} · {c.officialNo}</td>
                <td className="p-3">{c.override}</td>
                <td className="p-3 text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={unmaskM.isPending}
                    onClick={() => {
                      if (confirm(`Show the full address of ${c.name} again?`)) unmaskM.mutate(c.slug);
                    }}
                  >
                    Show again
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
