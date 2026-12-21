/** What the screens of core code show or leave out, per edition (spec 081 T066, T112). */
export type Product = {
  /** Creating companies, switching between them, and sharing with another company. */
  severalCompanies: boolean;
  /** Plans are sold here, so a company's plan means something. */
  plans: boolean;
  /** Under the AGPL, whoever uses the program over a network is offered its source code. */
  offersSource: boolean;
};
