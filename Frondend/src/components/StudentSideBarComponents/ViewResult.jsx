import ResultReport from "../ResultReport";

const ViewResult = ({ result, setViewResult }) => {
  return (
    <main className="mx-auto max-w-5xl p-4">
      <div className="result-print-actions mb-4 flex justify-between">
        <button
          type="button"
          onClick={() => setViewResult(false)}
          className="btn btn-outline btn-sm"
        >
          Back to results
        </button>
        <button
          type="button"
          onClick={() => window.print()}
          className="btn btn-primary btn-sm"
        >
          Print Result
        </button>
      </div>

      <ResultReport result={result} />
    </main>
  );
};

export default ViewResult;
