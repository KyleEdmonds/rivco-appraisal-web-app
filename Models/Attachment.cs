// ---------------------------------------------------------------------------
// Attachment.cs — a supporting PDF attached to an appraisal (cap-rate / lease
// rate comps, broker packets, etc.). Mirrors the JS attachment model in
// wwwroot/js/core.js (createEmptyParcel / normalizeParcel) 1:1.
//
// Lifecycle (mirrors PhotoRef's pending → upload flow):
//   { source: "pending", dataUrl }  → the whole PDF is a base64 data URL kept
//                                     client-side (state.data + IndexedDB).
//                                     Never written to the server until an
//                                     explicit Save-as-WIP / Finalize.
//   { source: "server", file }      → uploaded to storage/attachments/{apn}/
//                                     and referenced by file name. Set only by
//                                     the finalize flush (main.js).
// ---------------------------------------------------------------------------
using System.Text.Json.Serialization;

namespace RivCo.Models;

/// <summary>A single attached PDF reference. Resolved to a URL at render time.</summary>
public class Attachment
{
    /// <summary>Stable client-side id (used for reorder / delete).</summary>
    [JsonPropertyName("id")]
    public string Id { get; set; } = "";

    /// <summary>Display name shown in the Attachments tab and report caption.</summary>
    [JsonPropertyName("name")]
    public string Name { get; set; } = "";

    /// <summary>Optional user-editable display title. When empty the report
    /// caption falls back to <see cref="Name"/> (the uploaded file name).</summary>
    [JsonPropertyName("title")]
    public string? Title { get; set; }

    /// <summary>"pending" | "server".</summary>
    [JsonPropertyName("source")]
    public string Source { get; set; } = "pending";

    /// <summary>Base64 data URL of the whole PDF (only while source is "pending").</summary>
    [JsonPropertyName("dataUrl")]
    public string? DataUrl { get; set; }

    /// <summary>Uploaded file name under storage/attachments/{apn}/ (only when source is "server").</summary>
    [JsonPropertyName("file")]
    public string? File { get; set; }

    /// <summary>ISO-8601 creation stamp (yyyy-MM-dd), for ordering / display.</summary>
    [JsonPropertyName("createdAt")]
    public string CreatedAt { get; set; } = "";
}