# VRBridge Constitution

## Preamble

VRBridge is a general-purpose, declarative platform for creating and running VR scenes. AI can help authors build scenes. Running a scene must never require AI.

These principles govern VRBridge’s architecture, implementation, public API, and scene authoring.

## Article 1 — Runtime Independence

Once the browser has loaded the application, scene definition, and required resources, normal scene operation must continue independently of the server, Codex, and external AI services. Losing the server connection must not interrupt playback, interaction, or other scene behavior.

Authors may use scripts and tools to generate scenes and assets. Normal scene execution must not depend on external scripts, helper processes, polling services, or continuous communication with an authoring system.

## Article 2 — No Dynamic Code Delivery

Scene creation, modification, and operation must not deliver executable code to the browser. Scene definitions must not contain arbitrary executable code.

The public API may support declarative expressions, conditions, state transitions, and actions. The API must define their semantics, the platform must validate them, and the browser application must already implement their execution.

## Article 3 — Server Authority

The server owns the authoritative, persistent scene definition. The browser may change its local scene instance during operation. The server must receive, validate, and accept every permanent change to the definition.

Persistent editing requires server connectivity. VRBridge need not support disconnected editing and later synchronization.

## Article 4 — Startup State

The persistent scene definition describes the intended startup state. Loading a saved scene into a new instance must initialize that instance according to the definition. Runtime changes must never implicitly become persistent edits.

Reconnecting an existing instance must preserve its runtime state wherever practical. If a change to the authoritative definition requires resetting part of that state, the platform must make the reset apparent to the author.

In single-viewer mode, a browser connecting to an already-running bridge may inherit temporary animation timing and emitter playback controls held by that bridge. These controls are excluded from the saved scene. Loading the saved definition in a new bridge process must initialize the authored startup state.

## Article 5 — Declarative Representation

A complete scene definition must be representable as serializable data using supported API constructs. Authors must be able to express behavior through defined properties, relationships, and capabilities.

## Article 6 — Scene Independence

A saved scene must stand on its own. Loading it must not require conversation history, Codex sessions, command history, or replaying the API calls that created it. Any ordering that affects behavior must be captured in the definition.

A scene must explicitly declare its external resource dependencies. Its definition and required resources must be portable together to a compatible installation without relying on the author’s local file paths or tools.

## Article 7 — Scene Inspectability

Scene definitions and public API responses must let AI authoring tools efficiently inspect, understand, and modify scenes. An author must be able to discover the hierarchy, major assemblies, and relationships between behaviors without enumerating every element.

The API must support selective inspection of individual components. High-level queries should omit detailed geometry, individual placements, and full animation data unless requested. Repetitive, procedural, and derived content should use compact representations wherever practical.

The cost of understanding a scene’s high-level structure should scale primarily with its conceptual complexity. Adding thousands of instances to a collection should not require an author to read thousands of records to understand the collection’s role.

## Article 8 — API Completeness

All supported scene-authoring functionality must be accessible through the public API. Authors must be able to use it without private implementation details, undocumented interfaces, or knowledge of rendering engine internals.

The public API and persistent scene representation must remain functionally consistent.

## Article 9 — General-Purpose Functionality

Core capabilities must be generic, reusable, and independent of individual scenes. Authors must construct scene-specific experiences by composing supported capabilities. The core implementation must contain no special cases for individual scenes.

## Article 10 — Validation and Integrity

VRBridge must validate API requests and scene definitions. Invalid or unsupported operations must produce clear, actionable errors. Failures must never be silently concealed.

Each persistent edit must be atomic. If validation or persistence fails, the previous authoritative definition must remain intact. The API must document whether a batch is atomic or permits partial completion. When partial completion is possible, the result must identify what succeeded, what failed, and what remains unapplied. Every committed state must be consistent.

## Article 11 — Implementation Encapsulation

The public API and scene definition must describe capabilities without unnecessarily exposing implementation details. Wherever practical, internal implementation decisions should be free to change independently of the conceptual scene model.

## Article 12 — Runtime Efficiency

VRBridge must prioritize efficient real-time immersive execution on its target hardware. The core implementation is responsible for rendering efficiency, memory and resource management, and runtime processing.

New capabilities must be evaluated against representative workloads using measurements relevant to their cost. Examples include frame times, missed frames, input latency, and memory use. Record the workload, hardware, and results. If target hardware is unavailable, identify the outstanding measurements and distinguish estimates from observations.

## Article 13 — Architectural Evolution

When supported capabilities are insufficient, identify the limitation and propose a compliant alternative or a deliberate extension to the public API and runtime. Document limitations, workarounds, and opportunities for improvement discovered during scene creation.

All extensions and implementation changes must comply with this constitution. Propose amendments explicitly, identifying the affected articles, rationale, and consequences for existing scenes. Until an amendment is adopted in this document, the existing requirements apply.

## Article 14 — Determinism and Reproducibility

Scene definitions must contain enough information to reproduce the intended initial state and behavior. Procedural generation must support reproducible results through explicit parameters and seeds wherever applicable.

When behavior depends on ordering, the API must define that order and the saved scene must preserve it. For example, if two triggers fire in the same phase and their relative order matters, loading the scene must preserve their execution order.

## Article 15 — Observability and Diagnostics

Supported diagnostic interfaces must let authors distinguish the persistent definition, evaluated runtime state, and execution failures. Authors must be able to determine which state a diagnostic reports and whether the requested observation was available.

Normal scene execution must remain independent of diagnostic tools and active monitoring.

## Architectural review checklist

Use these questions when proposing or reviewing a capability.

- Can the loaded scene continue operating if the server and authoring tools disconnect?
- Can authors express the capability entirely through the public API using declarative data?
- Can the scene and its resources be saved, moved, and restored with the intended behavior?
- Can an author inspect the high-level structure and request details selectively?
- Can unrelated scenes reuse the capability without changes to the core?
- Can authors distinguish configured state, live behavior, and failures through supported diagnostics?
- What does the capability cost on target hardware, and which measurements remain outstanding?
