import type { IssueComment, TeamMember } from "@kivotasks/client";
import { filterMentionCandidates, formatMemberName } from "@kivotasks/client/display";
import { Avatar, Banner, Button, Card, OptionItem, TextField } from "@monorise-team/mobile/ui";
import Send from "lucide-react-native/icons/send";
import { useRef, useState, type ComponentRef } from "react";
import { ScrollView, StyleSheet, View, type TextInput } from "react-native";
import { client } from "../api";
import { useAppState } from "../app-state";
import { activeMention, insertMention, withMentionTokens, type PickedMention } from "../mentions";

/** Najwyższa długość komentarza przyjmowana przez serwer. */
const MAX_LENGTH = 10_000;
/** Tyle osób mieści się nad klawiaturą bez zasłaniania pola. */
const MAX_CANDIDATES = 4;

export interface CommentComposerProps {
  issueId: string;
  /** Osoby, które można wspomnieć; pusta lista wyłącza podpowiedzi. */
  members: readonly TeamMember[];
  onCreated: (comment: IssueComment) => void;
}

/** Pole nowego komentarza z podpowiedziami osób po wpisaniu `@`. */
export function CommentComposer({ issueId, members, onCreated }: CommentComposerProps) {
  const { describeError } = useAppState();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [text, setText] = useState("");
  const [cursor, setCursor] = useState(0);
  const [picked, setPicked] = useState<readonly PickedMention[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = members.length > 0 ? activeMention(text, cursor, picked) : null;
  const candidates = query ? filterMentionCandidates(members, query.query, MAX_CANDIDATES) : [];
  const empty = text.trim() === "";

  const pick = (member: TeamMember) => {
    if (!query) return;
    const next = insertMention(text, query, member, picked);
    setText(next.text);
    setPicked(next.picked);
    setCursor(next.cursor);
    // Telefon stawia kursor na końcu wstawionego tekstu, a wzmianka mogła powstać w środku zdania
    requestAnimationFrame(() => input.current?.setSelection(next.cursor, next.cursor));
  };

  const send = () => {
    setSending(true);
    setError(null);
    client.issues
      .createComment(issueId, { body: withMentionTokens(text, picked) })
      .then(
        (comment) => {
          setText("");
          setPicked([]);
          setCursor(0);
          input.current?.blur();
          onCreated(comment);
        },
        (reason: unknown) => setError(describeError(reason)),
      )
      .finally(() => setSending(false));
  };

  return (
    <Card style={styles.card}>
      {candidates.length > 0 ? (
        <ScrollView
          style={styles.candidates}
          keyboardShouldPersistTaps="always"
          role="radiogroup"
          aria-label="Wspomnij osobę z zespołu"
        >
          {candidates.map((member) => {
            const name = formatMemberName(member);
            return (
              <OptionItem
                key={member.accountId}
                label={name}
                leading={<Avatar name={name} seed={member.accountId} size={28} />}
                onPress={() => pick(member)}
                style={styles.candidate}
              />
            );
          })}
        </ScrollView>
      ) : null}
      {error ? <Banner tone="danger" message={error} /> : null}
      <TextField
        ref={input}
        label="Nowy komentarz"
        placeholder={members.length > 0 ? "Napisz komentarz, @ wspomina osobę" : "Napisz komentarz"}
        multiline
        maxLength={MAX_LENGTH}
        disabled={sending}
        value={text}
        onChangeText={setText}
        onSelectionChange={({ nativeEvent: { selection } }) => setCursor(selection.end)}
        style={styles.field}
      />
      {empty ? null : (
        <View style={styles.actions}>
          <Button size="sm" icon={Send} label={sending ? "Wysyłanie…" : "Wyślij"} busy={sending} onPress={send} />
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { padding: 8 },
  field: { maxHeight: 132 },
  candidates: { maxHeight: 192, flexGrow: 0 },
  candidate: { paddingHorizontal: 8 },
  actions: { flexDirection: "row", justifyContent: "flex-end" },
});
