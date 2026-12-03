"use client";

import type { Team, TeamMember } from "@kivotasks/client";
import { Avatar, Badge, Banner, Button, Card, EmptyState, Skeleton } from "@monorise-team/ui";
import { RefreshCw, Users } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { APP_PATHS, findTeamByKey, formatApiError } from "../app-views";
import { formatMemberName } from "../issue-ui";
import { useKivoTasks } from "../KivoTasksContext";
import { MemberAbsenceBadge, TeamHeader } from "./IssueBadges";

export function TeamMembersView({ teamKey }: { teamKey: string }) {
  const { teams, teamsLoading } = useKivoTasks();
  const team = useMemo(() => findTeamByKey(teams, teamKey), [teams, teamKey]);

  if (teamsLoading && !team) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie członków zespołu">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (!team) {
    return (
      <Card surface="middle" className="p-8">
        <EmptyState
          icon={<Users aria-hidden />}
          title="Nie znaleziono zespołu"
          description="Zespół o podanym kluczu nie istnieje albo nie masz do niego dostępu."
          action={
            <Button asChild variant="primary">
              <Link href={APP_PATHS.teams}>Wróć do listy zespołów</Link>
            </Button>
          }
        />
      </Card>
    );
  }

  return <TeamMembersSurface key={team.id} team={team} />;
}

export function TeamMembersListRows({ members, todayYmd }: { members: readonly TeamMember[]; todayYmd?: string }) {
  return (
    <div
      className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45"
      role="list"
      aria-label="Członkowie zespołu"
    >
      {members.map((member) => {
        const name = formatMemberName(member);
        return (
          <div
            key={member.accountId}
            role="listitem"
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
          >
            <div className="flex min-w-0 items-center gap-3">
              <Avatar name={name} seed={member.accountId} size="sm" />
              <span className="truncate text-sm font-medium text-text-primary">{name}</span>
            </div>
            <MemberAbsenceBadge absence={member.absence} todayYmd={todayYmd} />
          </div>
        );
      })}
    </div>
  );
}

function TeamMembersSurface({ team }: { team: Team }) {
  const { client, canWriteTeam, canManageTeamById, openCreateIssue } = useKivoTasks();
  const [membersState, setMembersState] = useState<{
    readonly teamId: string;
    readonly members: readonly TeamMember[];
    readonly error: string | null;
  } | null>(null);
  const [refreshCount, setRefreshCount] = useState(0);

  const loadMembers = useCallback(() => {
    setRefreshCount((prev) => prev + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    client.teams
      .members(team.id)
      .then((res) => {
        if (cancelled) return;
        setMembersState({ teamId: team.id, members: res.members, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setMembersState({
          teamId: team.id,
          members: [],
          error: formatApiError(error, "Nie udało się pobrać listy członków zespołu."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [client, team.id, refreshCount]);

  const current = membersState?.teamId === team.id ? membersState : null;
  const loading = !current;
  const members = current?.members ?? [];
  const error = current?.error ?? null;

  const canWrite = canWriteTeam(team.id);
  const canManage = canManageTeamById(team.id);

  return (
    <div className="flex flex-col gap-5">
      <TeamHeader
        team={team}
        activeTab="members"
        canWrite={canWrite}
        canManage={canManage}
        onNewIssue={() => openCreateIssue({ teamId: team.id })}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-text-primary">Członkowie zespołu</h2>
          {!loading ? <Badge tone="neutral">{members.length}</Badge> : null}
        </div>
        <Button variant="secondary" size="sm" icon={<RefreshCw aria-hidden />} disabled={loading} onClick={loadMembers}>
          Odśwież
        </Button>
      </div>

      {error ? <Banner tone="danger" message={error} /> : null}

      {loading ? (
        <div className="flex flex-col gap-2" aria-busy="true" aria-label="Wczytywanie członków zespołu">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : members.length === 0 ? (
        <Card surface="middle" className="p-8">
          <EmptyState
            icon={<Users aria-hidden />}
            title="Brak aktywnych członków zespołu"
            description="Członkowie zespołu pochodzą z jednostki organizacyjnej firmy w MonoriseCore i muszą mieć aktywne konto."
          />
        </Card>
      ) : (
        <TeamMembersListRows members={members} />
      )}
    </div>
  );
}
