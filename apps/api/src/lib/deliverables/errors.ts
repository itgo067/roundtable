/** Bad input from the model (it can fix the arguments and call again). */
export class DeliverableInputError extends Error {}
/** The format needs an optional service this install does not run. */
export class DeliverableUnavailableError extends Error {}
