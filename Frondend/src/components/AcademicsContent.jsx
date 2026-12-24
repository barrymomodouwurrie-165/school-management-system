import { useState } from "react";
import { FaPlus } from "react-icons/fa";
import ClassesContent from "./ClassesContent";
import SubjectsContent from "./SubjectsContent";
import ExamsContent from "./ExamsContent";
import AdminResults from "./AdminResults";
import AdminStudentResults from "./AdminStudentResults";
import AdminTermDates from "./AdminTermDates";

const AcademicsContent = ({ onViewClass, initialAcademicsTab }) => {
  const [addButton, setAddButton] = useState("");
  const [isActive, setIsActive] = useState(initialAcademicsTab || "classes");
  const [resultsView, setResultsView] = useState("publish");

  const handleAddButton = () => {
    if (isActive === "classes") setAddButton("addClass");
    if (isActive === "exams") setAddButton("addExam");
  };
  return (
    <div className="p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-start justify-between">
          <div className="flex flex-col">
            <h2 className="text-lg font-bold font-sans">ACADEMICS</h2>
            <p className="text-base-content/70">
              Classes, Subjects, Exams, Results, and Term Dates
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleAddButton}
          disabled={
            isActive === "subjects" ||
            isActive === "results" ||
            isActive === "term-dates"
          }
          title={
            isActive === "classes"
              ? "Create a classroom"
              : isActive === "exams"
                ? "Create an exam"
                : isActive === "subjects"
                  ? "Subjects are managed in the curriculum catalog"
                  : isActive === "term-dates"
                    ? "Set each term's dates below"
                    : "Publish or view results below"
          }
          className="btn btn-primary btn-sm flex justify-center rounded-md"
        >
          <span className="flex items-center gap-1">
            {isActive === "classes" ? (
              <>
                <FaPlus />
                Add Class
              </>
            ) : isActive === "subjects" ? (
              "Curriculum catalog"
            ) : isActive === "results" ? (
              "Results"
            ) : isActive === "term-dates" ? (
              "Term Dates"
            ) : (
              <>
                <FaPlus />
                Add Exam
              </>
            )}
          </span>
        </button>
      </div>
      <div className="my-4 grid grid-cols-2 sm:grid-cols-5">
        <button
          onClick={() => {
            setIsActive("classes");
            setAddButton("");
          }}
          className={`border-b-2 ${isActive === "classes" ? "border-blue-950" : ""}`}
        >
          Classes
        </button>
        <button
          onClick={() => {
            setIsActive("subjects");
            setAddButton("");
          }}
          className={`border-b-2 ${isActive === "subjects" ? "border-blue-950" : ""}`}
        >
          Subjects
        </button>
        <button
          onClick={() => {
            setIsActive("exams");
            setAddButton("");
          }}
          className={`border-b-2 ${isActive === "exams" ? "border-blue-950" : ""}`}
        >
          Exams
        </button>
        <button
          onClick={() => {
            setIsActive("results");
            setAddButton("");
          }}
          className={`border-b-2 ${isActive === "results" ? "border-blue-950" : ""}`}
        >
          Results
        </button>
        <button
          onClick={() => {
            setIsActive("term-dates");
            setAddButton("");
          }}
          className={`border-b-2 ${isActive === "term-dates" ? "border-blue-950" : ""}`}
        >
          Term Dates
        </button>
      </div>
      {isActive === "classes" ? (
        <ClassesContent
          addButton={addButton}
          setAddButton={setAddButton}
          onViewClass={onViewClass}
        />
      ) : isActive === "subjects" ? (
        <SubjectsContent addButton={addButton} setAddButton={setAddButton} />
      ) : isActive === "exams" ? (
        <ExamsContent addButton={addButton} setAddButton={setAddButton} />
      ) : isActive === "term-dates" ? (
        <AdminTermDates />
      ) : (
        <div className="space-y-4">
          <div className="flex gap-2">
            {[
              ["publish", "Publish results"],
              ["view", "View results"],
            ].map(([view, label]) => (
              <button
                key={view}
                type="button"
                aria-pressed={resultsView === view}
                className={`btn btn-sm ${resultsView === view ? "btn-primary" : "btn-outline"}`}
                onClick={() => setResultsView(view)}
              >
                {label}
              </button>
            ))}
          </div>
          {resultsView === "view" ? <AdminStudentResults /> : <AdminResults />}
        </div>
      )}
    </div>
  );
};

export default AcademicsContent;
