/**
 * The people beside a thing (assignee, author, maker): name and picture, never the address. The same row goes to
 * everybody in a live room, so it cannot be cut for each reader. Addresses come from the lists of people, which ask the
 * right to view the members (services/visible-people.service.ts).
 */
export const PERSON = { id: true, name: true, avatarUrl: true } as const;
