// ---------------------------------------------------------------------------
// PhotoRef.cs — photo reference + tenant (county branding) config.
//
// Photo lifecycle:
//   { source: "gis" }                       → /api/parcel-image/{apn}
//   { source: "upload", dataUrl, file? }    → pending: dataUrl (embedded in WIP
//                                             records so they render on any PC);
//                                             at finalize the blob is uploaded to
//                                             /api/parcel-photos/{apn}/{file} and
//                                             dataUrl is deleted (main.js
//                                             flushPendingPhotos)
//   { source: "map", dataUrl }              → Google static map; stays embedded
//                                             with the report, never uploaded
//   { source: "none" }                      → explicit no-image (no GIS fallback)
// ---------------------------------------------------------------------------
using System.Text.Json.Serialization;

namespace RivCo.Models;

/// <summary>A single photo reference. Resolved to a displayable URL at render time.</summary>
public class PhotoRef
{
    /// <summary>"gis" | "upload" | "none".</summary>
    [JsonPropertyName("source")]
    public string Source { get; set; } = "";

    /// <summary>Uploaded file name (only when <see cref="Source"/> is "upload").</summary>
    [JsonPropertyName("file")]
    public string? File { get; set; }

    /// <summary>Base64 data URL of a pending photo, embedded in WIP records so
    /// they render on any PC before finalize uploads the blob to storage and
    /// strips this field.</summary>
    [JsonPropertyName("dataUrl")]
    public string? DataUrl { get; set; }

    public static PhotoRef Gis() => new() { Source = "gis" };
    public static PhotoRef Upload(string file) => new() { Source = "upload", File = file };
    public static PhotoRef None() => new() { Source = "none" };
}

/// <summary>County branding, persisted in the server-side <c>tenant</c> table.</summary>
public class TenantConfig
{
    [JsonPropertyName("schemaVersion")]
    public string SchemaVersion { get; set; } = "1.0";

    [JsonPropertyName("county")]
    public string County { get; set; } = "";

    [JsonPropertyName("countyName")]
    public string CountyName { get; set; } = "";

    [JsonPropertyName("officeName")]
    public string OfficeName { get; set; } = "";

    [JsonPropertyName("sealUrl")]
    public string SealUrl { get; set; } = "";
}
