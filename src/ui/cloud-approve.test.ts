import { beforeEach, expect, it } from "vitest";

import {
    cloudPanelIsSimple,
    cloudPanelPurpose,
    cloudPanelTitleKey,
    cloudPlayerActionKey,
    cloudShowsDownloadSwitch,
    cloudShowsPlayerDownload,
    setCloudApprove,
    setCloudDownload,
    setCloudDownloadIntent,
    setCloudDownloadMode,
} from "./cloud-approve.js";

const approve = async (): Promise<void> => {};
const offered = {
    original: () => {},
    cut: { startSec: 1, endSec: 2 },
    saveCut: async () => {},
};

beforeEach(() => {
    setCloudApprove(null);
    setCloudDownload(null);
});

it("uses approve as the panel purpose for a pending clip", () => {
    setCloudApprove(approve);
    expect(cloudPanelPurpose()).toBe("approve");
    expect(cloudPanelIsSimple()).toBe(true);
    expect(cloudShowsDownloadSwitch()).toBe(false);
    expect(cloudShowsPlayerDownload()).toBe(false);
    expect(cloudPlayerActionKey()).toBe("export.approve");
    expect(cloudPanelTitleKey()).toBe("export.approve");
});

it("treats an approved clip as re-cut until download is requested", () => {
    setCloudDownload(offered);
    expect(cloudPanelPurpose()).toBe("retrim");
    expect(cloudPanelIsSimple()).toBe(true);
    expect(cloudShowsDownloadSwitch()).toBe(false);
    expect(cloudShowsPlayerDownload()).toBe(true);
    expect(cloudPlayerActionKey()).toBe("export.retrim");
    expect(cloudPanelTitleKey()).toBe("export.retrim");

    setCloudDownloadIntent(true);
    expect(cloudPanelPurpose()).toBe("download");
    expect(cloudShowsDownloadSwitch()).toBe(true);
    expect(cloudPanelIsSimple()).toBe(true);
    expect(cloudPlayerActionKey()).toBe("export.retrim");
    expect(cloudPanelTitleKey()).toBe("export.download");

    setCloudDownloadMode("custom");
    expect(cloudPanelIsSimple()).toBe(false);
});
