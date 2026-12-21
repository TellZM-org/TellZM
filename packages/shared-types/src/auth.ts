export type UserDTO = {
  id: string;
  clerkId: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  createdAt: Date;
};

export type JwtPayload = {
  sub: string;
  iat: number;
  exp: number;
  azp?: string;
};
