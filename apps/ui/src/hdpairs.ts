// WhatsApp HD pairs saved as two messages are shown once. The rule lives in the backend (packages/core/src/hdpairs.ts), because the
// shared media (chatMedia: gallery, sidebar, counts) has to leave out the same copy as the conversation view.
export { withoutHdTwins } from "../../../packages/core/src/hdpairs";
