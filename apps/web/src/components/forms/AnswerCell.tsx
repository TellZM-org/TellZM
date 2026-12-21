import type { FormFieldDef } from "@axon/shared-types";
import { answerText, answerTextForField, isAnswerFile } from "@axon/shared-types";
import { StoredLink } from "../ui/StoredLink";

/** One answer in the list of entries. The address of a file comes from whoever filled the form in. */
export function AnswerCell({ answer, field }: { answer: unknown; field?: FormFieldDef }) {
  const files = (Array.isArray(answer) ? answer : [answer]).filter(isAnswerFile);
  const text = field ? answerTextForField(field, answer) : answerText(answer);
  if (files.length === 0) return <>{text || "—"}</>;
  return (
    <>
      {files.map((file, i) => (
        <StoredLink
          key={file.fileId ?? i}
          href={file.storageUrl ?? file.dataUrl}
          kind="attachment"
          downloadName={file.fileName}
          title={file.fileName}
          className="block truncate text-accent hover:underline"
          textClassName="block truncate"
        >
          {file.fileName}
        </StoredLink>
      ))}
    </>
  );
}
