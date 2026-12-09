import type { InitiativeSummary } from "@kivotasks/client";
import { describe, expect, it } from "vitest";
import { NO_INITIATIVE_GROUP_KEY, NO_INITIATIVE_GROUP_LABEL, groupProjectsByInitiative } from "@/app/app/initiative-ui";

function makeInitiative(overrides: Partial<InitiativeSummary> & { id: string; name: string }): InitiativeSummary {
  return {
    status: "ACTIVE",
    owner: null,
    targetDate: null,
    sortOrder: 0,
    archivedAt: null,
    projectIds: [],
    progress: { total: 0, completed: 0, canceled: 0, percent: 0 },
    health: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("grupowanie projektów według inicjatyw na osi czasu", () => {
  it("umieszcza projekt przypisany do dwóch inicjatyw pod każdą z nich zgodnie z kolejnością sortOrder", () => {
    const projects = [
      { id: "proj-magazyn", name: "Nowy magazyn w Gdańsku" },
      { id: "proj-rekrutacja", name: "Rekrutacja zespołu" },
    ];
    const initiatives = [
      makeInitiative({
        id: "init-2",
        name: "Ekspansja północ",
        sortOrder: 2,
        projectIds: ["proj-magazyn"],
      }),
      makeInitiative({
        id: "init-1",
        name: "Otwarcie oddziału w Gdańsku",
        sortOrder: 1,
        projectIds: ["proj-magazyn", "proj-rekrutacja"],
      }),
    ];

    const groups = groupProjectsByInitiative(projects, initiatives);

    expect(groups.map((g) => g.label)).toEqual(["Otwarcie oddziału w Gdańsku", "Ekspansja północ"]);
    expect(groups[0]?.projects.map((p) => p.id)).toEqual(["proj-magazyn", "proj-rekrutacja"]);
    expect(groups[1]?.projects.map((p) => p.id)).toEqual(["proj-magazyn"]);
  });

  it("zbiera projekty bez inicjatywy w grupie „Bez inicjatywy” na końcu i pomija ją, gdy wszystkie są przypisane", () => {
    const projects = [
      { id: "proj-1", name: "Nowy magazyn w Gdańsku" },
      { id: "proj-2", name: "Porządki w dokumentacji" },
    ];
    const initiatives = [
      makeInitiative({
        id: "init-1",
        name: "Otwarcie oddziału w Gdańsku",
        sortOrder: 0,
        projectIds: ["proj-1"],
      }),
    ];

    const withUnassigned = groupProjectsByInitiative(projects, initiatives);
    expect(withUnassigned.map((g) => ({ key: g.key, label: g.label, ids: g.projects.map((p) => p.id) }))).toEqual([
      { key: "init-1", label: "Otwarcie oddziału w Gdańsku", ids: ["proj-1"] },
      { key: NO_INITIATIVE_GROUP_KEY, label: NO_INITIATIVE_GROUP_LABEL, ids: ["proj-2"] },
    ]);

    const allAssigned = groupProjectsByInitiative([projects[0]!], initiatives);
    expect(allAssigned).toHaveLength(1);
    expect(allAssigned[0]?.key).toBe("init-1");
  });

  it("domyślnie pomija inicjatywy zarchiwizowane i uwzględnia je dopiero przy włączonym pokazywaniu archiwum", () => {
    const projects = [
      { id: "proj-1", name: "Nowy magazyn w Gdańsku" },
      { id: "proj-2", name: "Projekt archiwalnej inicjatywy" },
    ];
    const initiatives = [
      makeInitiative({
        id: "init-active",
        name: "Aktywna inicjatywa",
        sortOrder: 0,
        projectIds: ["proj-1"],
      }),
      makeInitiative({
        id: "init-archived",
        name: "Zarchiwizowana inicjatywa",
        sortOrder: 1,
        archivedAt: "2026-12-05T12:00:00.000Z",
        projectIds: ["proj-2"],
      }),
    ];

    const defaultGroups = groupProjectsByInitiative(projects, initiatives);
    expect(defaultGroups.map((g) => g.label)).toEqual(["Aktywna inicjatywa", NO_INITIATIVE_GROUP_LABEL]);
    expect(defaultGroups[1]?.projects.map((p) => p.id)).toEqual(["proj-2"]);

    const withArchived = groupProjectsByInitiative(projects, initiatives, { includeArchived: true });
    expect(withArchived.map((g) => g.label)).toEqual(["Aktywna inicjatywa", "Zarchiwizowana inicjatywa"]);
    expect(withArchived[1]?.projects.map((p) => p.id)).toEqual(["proj-2"]);
  });
});
