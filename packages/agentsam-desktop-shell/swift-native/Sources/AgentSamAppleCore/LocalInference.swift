import CoreML
import Foundation
import Metal

public enum AppleInferenceError: Error, LocalizedError {
    case invalidModel, unsupportedFeature(String), invalidInput(String), unavailable, executionFailed
    public var errorDescription: String? {
        switch self {
        case .invalidModel: return "Select a local .mlmodel or .mlmodelc model."
        case .unsupportedFeature(let key): return "The model needs a richer input adapter for \(key)."
        case .invalidInput(let key): return "Enter a valid value for \(key)."
        case .unavailable: return "Metal compute is unavailable."
        case .executionFailed: return "The local compute command did not complete."
        }
    }
}
public struct ScalarModelInput: Identifiable, Sendable {
    public let name: String
    public let integer: Bool
    public var id: String { name }
}

/// Local, user-selected callable Core ML model; no downloads, network, or
/// fabricated model inventory. The UI currently supports scalar input models.
public final class LocalCoreMLModel {
    private let model: MLModel
    private let compiledTemporaryURL: URL?
    public let inputs: [ScalarModelInput]
    public init(url: URL, computeUnits: MLComputeUnits = .all) throws {
        guard url.isFileURL, ["mlmodel", "mlmodelc"].contains(url.pathExtension.lowercased()) else {
            throw AppleInferenceError.invalidModel
        }
        let compiled = url.pathExtension.lowercased() == "mlmodel" ? try MLModel.compileModel(at: url) : url
        compiledTemporaryURL = compiled != url ? compiled : nil
        var ready = false
        defer { if !ready, compiled != url { try? FileManager.default.removeItem(at: compiled) } }
        let configuration = MLModelConfiguration()
        configuration.computeUnits = computeUnits
        model = try MLModel(contentsOf: compiled, configuration: configuration)
        inputs = try model.modelDescription.inputDescriptionsByName.sorted(by: { $0.key < $1.key }).map { name, item in
            guard item.type == .double || item.type == .int64 else { throw AppleInferenceError.unsupportedFeature(name) }
            return ScalarModelInput(name: name, integer: item.type == .int64)
        }
        ready = true
    }
    deinit { if let compiledTemporaryURL { try? FileManager.default.removeItem(at: compiledTemporaryURL) } }
    public func predict(_ values: [String: String]) throws -> [String: String] {
        var features: [String: MLFeatureValue] = [:]
        for input in inputs {
            guard let raw = values[input.name] else { throw AppleInferenceError.invalidInput(input.name) }
            if input.integer {
                guard let value = Int64(raw) else { throw AppleInferenceError.invalidInput(input.name) }
                features[input.name] = MLFeatureValue(int64: value)
            } else {
                guard let value = Double(raw), value.isFinite else { throw AppleInferenceError.invalidInput(input.name) }
                features[input.name] = MLFeatureValue(double: value)
            }
        }
        let result = try model.prediction(from: MLDictionaryFeatureProvider(dictionary: features))
        var output: [String: String] = [:]
        for name in result.featureNames.sorted() {
            guard let value = result.featureValue(for: name) else { continue }
            switch value.type {
            case .double: output[name] = String(value.doubleValue)
            case .int64: output[name] = String(value.int64Value)
            case .string: output[name] = value.stringValue
            default: output[name] = "Structured output (\(value.type.rawValue))"
            }
        }
        return output
    }
}

/// Real bounded GPU operation, separate from claims about any model's chosen
/// Core ML execution device.
public enum MetalComputeProbe {
    public static func double(_ values: [Float]) throws -> [Float] {
        guard !values.isEmpty, values.count <= 4096,
              let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue()
        else { throw AppleInferenceError.unavailable }
        let source = """
        #include <metal_stdlib>
        using namespace metal;
        kernel void doubled(device float *values [[buffer(0)]], uint i [[thread_position_in_grid]]) {
            values[i] *= 2.0;
        }
        """
        let library = try device.makeLibrary(source: source, options: nil)
        guard let function = library.makeFunction(name: "doubled") else { throw AppleInferenceError.executionFailed }
        let pipeline = try device.makeComputePipelineState(function: function)
        let count = values.count
        let buffer = values.withUnsafeBytes { bytes in device.makeBuffer(bytes: bytes.baseAddress!, length: bytes.count, options: .storageModeShared) }
        guard let buffer, let command = queue.makeCommandBuffer(), let encoder = command.makeComputeCommandEncoder()
        else { throw AppleInferenceError.executionFailed }
        encoder.setComputePipelineState(pipeline); encoder.setBuffer(buffer, offset: 0, index: 0)
        encoder.dispatchThreads(MTLSize(width: count, height: 1, depth: 1),
                                threadsPerThreadgroup: MTLSize(width: min(count, pipeline.maxTotalThreadsPerThreadgroup), height: 1, depth: 1))
        encoder.endEncoding(); command.commit(); command.waitUntilCompleted()
        guard command.status == .completed else { throw AppleInferenceError.executionFailed }
        return Array(UnsafeBufferPointer(start: buffer.contents().assumingMemoryBound(to: Float.self), count: count))
    }
}
