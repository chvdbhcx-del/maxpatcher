import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { Script } from "node:vm";

// Скрипты оболочки и страницы (public/_hv/a) не собираются: синтаксическая ошибка в одном из них
// выключает всё приложение на iPhone. Проверяем, что каждый разбирается.
test("скрипты public/_hv/a разбираются", () => {
  for (const dir of ["public/_hv/a", "public/_hv/a/shared"]) {
    for (const f of readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((n) => n.endsWith(".js"))) {
      const src = readFileSync(new URL(`../${dir}/${f}`, import.meta.url), "utf8");
      assert.doesNotThrow(() => new Script(src, { filename: `${dir}/${f}` }), `${dir}/${f}`);
    }
  }
});
