import { Dectog } from './Dectog';

export default Dectog;
export { Dectog, DectogSdk } from './Dectog';
export type {
  DectogConversion,
  DectogDependencies,
  DectogLinkFields,
  DectogPurchaseType,
  DectogStore,
  DectogSubscription,
  DectogTransactionType,
} from './Dectog';
export type { DectogAdvertisingId, DectogCollection, DectogConfig } from './config';
export { DectogError } from './errors';
export type { DectogErrorType } from './errors';
export { isResolved } from './models/click';
export type { DectogClickParams, DectogLinkClick } from './models/click';
export type {
  DectogAppInstallLink,
  DectogAppInstallResponse,
  DectogAppleSearchAds,
  DectogAppOpen,
  DectogDeferredRoute,
} from './models/install';
export type { DectogLink, DectogLinkPage, DectogLinkResolution, DectogRoutingRule, DectogTempLink } from './models/links';
export type { DectogDiagnostics, DectogEnvironment, DectogSdkConfig } from './models/sdkConfig';
export type { NavigationRefLike, ScreenTrackingOptions } from './navigation';
export { DectogPasteButton } from './PasteButton';
export type { DectogPasteButtonProps } from './PasteButton';
export { SDK_VERSION } from './version';
