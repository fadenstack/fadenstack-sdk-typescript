import {
  EndpointContextLengthError,
  EndpointKeyRejectedError,
  EndpointModelNotFoundError,
  EndpointNotCompatibleError,
  EndpointOriginRefusedError,
  EndpointPlainHttpRefusedError,
  ErrorCodes,
  FadenstackApiError,
  FadenstackError,
  FadenstackRateLimitedError,
  FadenstackSignInRequiredError,
  FadenstackStreamError,
  FadenstackUnreachableError,
  ServerCertificateError,
  pictureRefusalOf,
} from "@fadenstack/client";
import type { UiStrings } from "./strings.js";

/** The first of the SDK's own errors in the chain (an app's wrapper's `cause`), or undefined. */
function firstOfSdk(error: unknown): FadenstackError | undefined {
  for (let e: unknown = error, depth = 0; e instanceof Error && depth < 8; e = e.cause, depth++) {
    if (e instanceof FadenstackError) return e;
  }
  return undefined;
}

/**
 * What a person is told about a failure, in the panel's language (sdk 0.3.1-rc.4; OWASP ASVS 5.0 V16.5.1): one sentence per kind the
 * SDK knows -- a key or an origin refused, too many requests, a chat too long for the model, a model or an API not there, a server not
 * reachable or not trusted, a sign-in that ended, a picture refused -- and the status alone for another error of the person's own AI. A
 * Fadenstack server's refusal keeps the server's own words, written for the person. Anything else, an app's own errors included, gets
 * `failureGeneric`: the error's message is never shown, since it can hold a path, a name or what the person wrote. The chat uses it for
 * a failed turn; an app can use it for its own error lines. With `turn`, for a failed chat turn: a chat its server answered with 404
 * says that the model may no longer be offered (a retired model) or the address may be wrong. .NET: `UiStrings.FailureText(Exception)`.
 */
export function failureText(strings: UiStrings, error: unknown, options: { turn?: boolean } = {}): string {
  const refusal = pictureRefusalOf(error);
  if (refusal === "type") return strings.pictureTypeNotAllowed;
  if (refusal === "missing") return strings.pictureMissing;
  if (refusal === "embeds") return strings.embedsNotAllowed;
  if (refusal === "notChecked") return strings.picturesRefusedUnchecked;
  const known = firstOfSdk(error);
  if (known === undefined) return strings.failureGeneric;
  if (known instanceof FadenstackApiError && known.isImagesDisabled) return strings.imagesDisabled;
  if (known instanceof EndpointKeyRejectedError) return strings.wizardProblem.KeyRejected;
  if (known instanceof EndpointOriginRefusedError) return strings.wizardProblem.OriginRefused;
  if (known instanceof EndpointModelNotFoundError) return strings.wizardProblem.ModelNotFound;
  // A chat answered 404: most often a model the server no longer offers (OpenRouter retires models), else a wrong address.
  if (options.turn && known instanceof EndpointNotCompatibleError && known.status === 404) return strings.failureChatNotFound;
  if (known instanceof EndpointNotCompatibleError) return strings.wizardProblem.NotCompatible;
  if (known instanceof EndpointContextLengthError) return strings.failureTooLong;
  if (known instanceof FadenstackRateLimitedError && known.fromEndpoint) return strings.wizardProblem.RateLimited; // the server's own 429 keeps its words
  if (known instanceof EndpointPlainHttpRefusedError) return strings.wizardProblem.PlainHttpRefused;
  if (known instanceof ServerCertificateError) return strings.wizardProblem.CertificateNotTrusted;
  if (known instanceof FadenstackUnreachableError) return strings.wizardProblem.Unreachable;
  if (known instanceof FadenstackSignInRequiredError) return strings.wizardSignInEnded;
  const code = known instanceof FadenstackApiError || known instanceof FadenstackStreamError ? known.code : undefined;
  if (known.fromEndpoint && code === ErrorCodes.contextLengthExceeded) return strings.failureTooLong;
  if (known instanceof FadenstackStreamError && known.fromEndpoint) return strings.failureBrokeOff;
  if (known instanceof FadenstackApiError && known.fromEndpoint) return strings.failureServerError(String(known.status));
  if ((known instanceof FadenstackApiError || known instanceof FadenstackStreamError) && known.message.trim() !== "") {
    return known.message; // the Fadenstack server's own words for the person (a refusal names its cause)
  }
  return strings.failureGeneric;
}

/**
 * What a host's own hook says when it throws (before a send or a command, the turn's gate, a context provider): its message, as the
 * host wrote it for the person, as before. An SDK error that comes up through the hook gets `failureText`.
 */
export function hostErrorText(strings: UiStrings, error: unknown): string {
  if (firstOfSdk(error) !== undefined) return failureText(strings, error);
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message.trim() === "" ? strings.failureGeneric : message;
}
