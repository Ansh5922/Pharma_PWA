import {
  useEffect,
  useId,
  useState,
  type KeyboardEvent,
  type Ref,
} from "react";
import type { ProductListRow } from "../../db/queries.ts";
import { db } from "../../lib/db-client.ts";
import type { SearchHit } from "../../nlp/product-index.ts";
import { formatMrp, stockText } from "../format.ts";
import { toast } from "../toast.ts";
import { DictateButton } from "./DictateButton.tsx";
import { ScanButton } from "./ScanButton.tsx";

interface Props {
  onPick: (p: ProductListRow) => void;
  label?: string;
  placeholder?: string;
  autoFocus?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  /** Hide products with no stock from the results (billing). */
  inStockFirst?: boolean;
}

const BARCODE = /^\d{8,14}$/;

/**
 * Search box with a keyboard-driven result list: type, ↑/↓, Enter. A USB barcode scanner (types
 * digits then Enter, very fast) is looked up directly, without waiting for the search.
 */
export function ProductPicker({
  onPick,
  label = "Find medicine",
  placeholder = "Name, salt, or scan barcode",
  autoFocus,
  inputRef,
  inStockFirst,
}: Props) {
  const id = useId();
  const [text, setText] = useState("");
  const [result, setResult] = useState<{ q: string; hits: SearchHit[] }>({
    q: "",
    hits: [],
  });
  const [active, setActive] = useState(0);
  const q = text.trim();

  useEffect(() => {
    if (!q) return;
    let live = true;
    const t = setTimeout(() => {
      void db.call("searchProducts", q, 12).then(
        (hits) => {
          if (!live) return;
          const sorted = inStockFirst
            ? [...hits].sort(
                (a, b) =>
                  Number(b.product.stock > 0) - Number(a.product.stock > 0),
              )
            : hits;
          setResult({ q, hits: sorted });
          setActive(0);
        },
        () => undefined,
      );
    }, 60);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, inStockFirst]);

  const hits = q && result.q === q ? result.hits : [];
  const open = hits.length > 0;

  const pick = (p: ProductListRow) => {
    onPick(p);
    setText("");
    setResult({ q: "", hits: [] });
  };

  const byBarcode = async (code: string) => {
    const p = await db.call("productByBarcode", code);
    if (p) pick(p);
    else {
      setText("");
      toast.error(`No product has barcode ${code}. Add it on the product's page (Edit product → Barcode).`);
    }
  };

  const onKeyDown = async (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && open) {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, hits.length - 1));
    } else if (e.key === "ArrowUp" && open) {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Escape") {
      setText("");
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (BARCODE.test(q)) {
        await byBarcode(q);
        return;
      }
      const hit = hits[active];
      if (hit) pick(hit.product);
      else if (q) {
        // Enter pressed before the debounced search came back: search now and take the best match.
        const now = await db.call("searchProducts", q, 1);
        if (now[0]) pick(now[0].product);
        else toast.error(`No medicine matches "${q}"`);
      }
    }
  };

  return (
    <div className="relative">
      <label htmlFor={id} className="label">
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          ref={inputRef}
          className="input min-w-0 flex-1"
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-activedescendant={open ? `${id}-opt-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          autoFocus={autoFocus}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => void onKeyDown(e)}
        />
        <DictateButton label={`${label} by voice`} onText={setText} />
        <ScanButton label="" onCode={(c) => void byBarcode(c.trim())} />
      </div>
      {open && (
        <ul
          id={`${id}-list`}
          role="listbox"
          className="absolute z-20 mt-1 max-h-80 w-full overflow-auto rounded-md border border-slate-200 bg-white shadow-lg"
        >
          {hits.map((h, i) => (
            <li
              key={h.product.id}
              id={`${id}-opt-${i}`}
              role="option"
              aria-selected={i === active}
              className={`cursor-pointer px-3 py-2 text-sm ${i === active ? "bg-brand-50" : ""}`}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(h.product);
              }}
              onMouseEnter={() => setActive(i)}
            >
              <div className="flex gap-2">
                <span className="flex-1 font-medium">
                  {h.product.displayName}
                </span>
                <span
                  className={
                    h.product.stock > 0 ? "text-slate-700" : "text-red-700"
                  }
                >
                  {stockText(h.product.stock, h.product.units)}
                </span>
              </div>
              <div className="flex gap-2 text-xs text-slate-500">
                <span className="flex-1 truncate">
                  {h.product.form} · {h.product.composition}
                </span>
                <span>{formatMrp(h.product.mrpPaise, h.product.mrpUnit)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
