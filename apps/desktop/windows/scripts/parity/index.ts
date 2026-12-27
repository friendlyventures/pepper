import { createElement, useLayoutEffect, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { colorsById, useAppearance, isDarkTheme } from '../../../../mobile/appearance';

const modules = import.meta.glob<{ cases: Record<string, ComponentType> }>('./*.tsx', { eager: true });
const entries = new Map<string, ComponentType>();
for (const module of Object.values(modules)) {
  if (!module.cases) continue;
  for (const [name, scenario] of Object.entries(module.cases)) {
    if (entries.has(name)) throw new Error('Duplicate parity case ' + name);
    entries.set(name, scenario);
  }
}

function Screen({ scenario }: { scenario: ComponentType }) {
  const { active } = useAppearance();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.colorScheme = isDarkTheme(active) ? 'dark' : 'light';
    for (const [key, value] of Object.entries(colorsById[active])) root.style.setProperty('--' + key, value);
  }, [active]);
  return createElement(scenario);
}

const id = new URLSearchParams(location.search).get('id') ?? document.documentElement.dataset.scenario;
if (id) {
  const scenario = entries.get(id);
  if (!scenario) throw new Error('Missing parity case ' + id);
  createRoot(document.querySelector('.win-app')!).render(createElement(Screen, { scenario }));
}
Object.assign(window, { parityCases: [...entries.keys()] });
