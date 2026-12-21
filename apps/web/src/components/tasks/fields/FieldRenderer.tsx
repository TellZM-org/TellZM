'use client';

import { TextField } from './TextField';
import { NumberField } from './NumberField';
import { DateField } from './DateField';
import { SelectField } from './SelectField';
import { MultiSelectField } from './MultiSelectField';
import { CheckboxField } from './CheckboxField';
import { UrlField } from './UrlField';
import { PersonField } from './PersonField';

type SelectOption = {
  key: string;
  label: string;
  color: string;
};

type Member = {
  userId: string;
  name: string | null;
};

type FieldConfig = {
  options?: SelectOption[];
};

type FieldRendererProps = {
  field: {
    type: string;
    config?: FieldConfig;
  };
  value: unknown;
  mode: 'display' | 'edit';
  onChange: (v: unknown) => void;
  members?: Member[];
};

export function FieldRenderer({
  field,
  value,
  mode,
  onChange,
  members,
}: FieldRendererProps) {
  const options = field.config?.options ?? [];

  switch (field.type) {
    case 'TEXT':
      return (
        <TextField
          value={typeof value === 'string' ? value : null}
          mode={mode}
          onChange={onChange}
        />
      );

    case 'NUMBER':
      return (
        <NumberField
          value={typeof value === 'number' ? value : null}
          mode={mode}
          onChange={onChange}
        />
      );

    case 'DATE':
      return (
        <DateField
          value={typeof value === 'string' ? value : null}
          mode={mode}
          onChange={onChange}
        />
      );

    case 'SELECT':
      return (
        <SelectField
          value={typeof value === 'string' ? value : null}
          mode={mode}
          onChange={onChange}
          options={options}
        />
      );

    case 'MULTI_SELECT':
      return (
        <MultiSelectField
          value={Array.isArray(value) ? (value as string[]) : []}
          mode={mode}
          onChange={onChange}
          options={options}
        />
      );

    case 'CHECKBOX':
      return (
        <CheckboxField
          value={typeof value === 'boolean' ? value : false}
          mode={mode}
          onChange={onChange}
        />
      );

    case 'URL':
      return (
        <UrlField
          value={typeof value === 'string' ? value : null}
          mode={mode}
          onChange={onChange}
        />
      );

    case 'PERSON':
      return (
        <PersonField
          value={typeof value === 'string' ? value : null}
          mode={mode}
          onChange={onChange}
          members={members ?? []}
        />
      );

    default:
      return (
        <span className="text-sm text-text-muted">
          Unsupported field type: {field.type}
        </span>
      );
  }
}
